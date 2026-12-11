// customerImport.js
// Ad hoc application integration with the EXTERNAL customer system.
// That system exports all customers every night as a CSV file that can be
// fetched with an HTTP GET (see the assignment). Enterprise Integration Patterns:
//
//   1. File Transfer + Channel Adapter : fetch the export file over HTTP
//   2. Message Translator             : CSV row (external format) -> our Customer model
//   3. Invalid Message Channel        : rows that fail validation go to a separate
//                                       queue (customer_import_invalid) for manual repair
//   4. Idempotent Receiver            : customers that already exist are skipped,
//                                       so importing the same file twice is harmless
//   5. Event Message                  : every new customer is announced as
//                                       customer_created for the other contexts
//
// The import runs once shortly after startup, every night at IMPORT_HOUR, and on
// demand via POST /customer/import.
const bus = require("./messageBus");
const dbService = require("./dbService");

const EXPORT_URL = process.env.CUSTOMER_EXPORT_URL || "http://external-customer-system/fake_customer_data_export.csv";
const IMPORT_HOUR = Number(process.env.IMPORT_HOUR ?? 2);
const STARTUP_DELAY_SECONDS = Number(process.env.IMPORT_STARTUP_DELAY_SECONDS ?? 15);
const INVALID_MESSAGE_CHANNEL = "customer_import_invalid";

let lastImport = null;

// --- 1. Channel adapter: get the file from the external system -------------
async function fetchExport() {
    const response = await fetch(EXPORT_URL);
    if (!response.ok) {
        throw new Error(`External customer system returned HTTP ${response.status}`);
    }
    return response.text();
}

// Minimal CSV parser (RFC 4180: quoted fields may contain commas and "")
function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (inQuotes) {
            if (char === '"' && text[i + 1] === '"') {
                field += '"';
                i++;
            } else if (char === '"') {
                inQuotes = false;
            } else {
                field += char;
            }
        } else if (char === '"') {
            inQuotes = true;
        } else if (char === ",") {
            row.push(field);
            field = "";
        } else if (char === "\n" || char === "\r") {
            if (char === "\r" && text[i + 1] === "\n") {
                i++;
            }
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
        } else {
            field += char;
        }
    }
    if (field !== "" || row.length > 0) {
        row.push(field);
        rows.push(row);
    }

    const [header, ...records] = rows.filter((r) => r.some((value) => value.trim() !== ""));
    return records.map((record) => Object.fromEntries(header.map((name, index) => [name.trim(), (record[index] ?? "").trim()])));
}

// --- 2. Message translator: external CSV format -> internal Customer --------
function translate(row) {
    return {
        companyName: row["Company Name"] || null,
        firstName: row["First Name"] || null,
        lastName: row["Last Name"] || null,
        phoneNumber: row["Phone Number"] || null,
        address: row["Address"] || null,
        source: "csv_import"
    };
}

// Returns a list of problems; an empty list means the customer is valid
function validate(customer) {
    const problems = [];
    if (!customer.firstName) problems.push("First Name is missing");
    if (!customer.lastName) problems.push("Last Name is missing");
    if (!customer.address) problems.push("Address is missing");
    return problems;
}

// --- The import itself --------------------------------------------------------
async function runImport(trigger) {
    console.log(`[CustomerImport] Import started (${trigger}) from ${EXPORT_URL}`);
    const result = { trigger, source: EXPORT_URL, startedAt: new Date(), total: 0, imported: 0, skipped: 0, invalid: 0 };

    try {
        const rows = parseCsv(await fetchExport());
        result.total = rows.length;

        for (const [index, row] of rows.entries()) {
            const customer = translate(row);
            const problems = validate(customer);

            // 3. Invalid message channel
            if (problems.length > 0) {
                result.invalid++;
                await bus.sendToQueue(INVALID_MESSAGE_CHANNEL, { line: index + 2, row, problems, importedAt: new Date() });
                continue;
            }

            // 4. Idempotent receiver
            const { customer: saved, imported } = await dbService.importCustomer(customer);
            if (!imported) {
                result.skipped++;
                continue;
            }

            // 5. Announce the new customer
            result.imported++;
            bus.publish("customer_created", dbService.toEvent(saved));
        }

        result.status = "completed";
    } catch (err) {
        result.status = "failed";
        result.error = err.message;
        console.error(`[CustomerImport] Import failed: ${err.message}`);
    }

    result.finishedAt = new Date();
    lastImport = result;
    await dbService.createEventLog("CSV import", JSON.stringify(result));
    console.log(`[CustomerImport] ${JSON.stringify(result)}`);
    return result;
}

// Milliseconds until the next IMPORT_HOUR:00
function msUntilNextRun() {
    const now = new Date();
    const next = new Date(now);
    next.setHours(IMPORT_HOUR, 0, 0, 0);
    if (next <= now) {
        next.setDate(next.getDate() + 1);
    }
    return next - now;
}

function scheduleNightly() {
    const wait = msUntilNextRun();
    console.log(`[CustomerImport] Next nightly import in ${Math.round(wait / 60000)} minutes`);
    setTimeout(async () => {
        await runImport("nightly");
        scheduleNightly();
    }, wait);
}

// Start the schedule. The first import waits a little so the other services
// have bound their queues and receive the customer_created events.
function start() {
    setTimeout(() => runImport("startup"), STARTUP_DELAY_SECONDS * 1000);
    scheduleNightly();
}

module.exports = {
    start,
    runImport,
    getLastImport: () => lastImport,
    INVALID_MESSAGE_CHANNEL
};
