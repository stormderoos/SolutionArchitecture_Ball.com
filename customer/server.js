// Customer service - customers, support tickets and order tracking for the
// service department (FR6, FR7, FR10). Also the integration with the external
// customer system (see customerImport.js).
// Publishes: customer_created, customer_updated, customer_deleted
// Consumes:  order_created, order_status_updated, shipment_dispatched
const express = require("express");
const bus = require("./messageBus");
const pool = require("./db");
const dbService = require("./dbService");
const customerImport = require("./customerImport");

const SERVICE = "CustomerService";
const PORT = 5003;

const SUBSCRIPTIONS = ["order_created", "order_status_updated", "shipment_dispatched"];

// ===== Incoming events -> tracking view + notifications =====
async function handleEvent(event, data) {
    if (event === "order_created") {
        await dbService.trackNewOrder(data);
        if (!data.replay) {
            await dbService.notify(data.customerId, data.orderId, "order_confirmation",
                `Thank you for your order ${data.orderId} (total €${data.totalAmount}).`);
        }
    } else if (event === "order_status_updated") {
        await dbService.updateOrderStatus(data.orderId, data.orderStatus);
        if (!data.replay && data.orderStatus === "Delivered") {
            await dbService.notify(data.customerId, data.orderId, "delivered", `Your order ${data.orderId} has been delivered.`);
        }
        if (!data.replay && data.orderStatus === "Cancelled") {
            await dbService.notify(data.customerId, data.orderId, "cancelled", `Your order ${data.orderId} has been cancelled.`);
        }
    } else if (event === "shipment_dispatched") {
        await dbService.setShipmentInfo(data.orderId, data.carrier, data.trackingCode);
    }
}

// ===== HTTP API =====
const app = express();
app.disable("x-powered-by");
app.use(express.json());
app.use((req, res, next) => {
    console.log(`[Web] ${req.method} ${req.originalUrl}`);
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Headers", "*");
    res.set("Access-Control-Allow-Methods", "*");
    next();
});

function sendError(res, err) {
    res.status(err.status || 500).json({ error: err.message });
}

// NFR8: health check
app.get("/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");
        res.json({ service: SERVICE, status: "ok", database: "up", messageBus: bus.isConnected() ? "up" : "down" });
    } catch (err) {
        res.status(503).json({ service: SERVICE, status: "error", error: err.message });
    }
});

// ===== Customers =====
// Body: { "firstName": "...", "lastName": "...", "companyName": "...", "phoneNumber": "...", "address": "..." }
app.post("/customer/create", async (req, res) => {
    try {
        const customer = await dbService.createCustomer(req.body);
        bus.publish("customer_created", dbService.toEvent(customer));
        res.status(201).json(customer);
    } catch (err) {
        sendError(res, err);
    }
});

app.get("/customer", async (req, res) => {
    try {
        res.json(await dbService.getAllCustomers());
    } catch (err) {
        sendError(res, err);
    }
});

app.get("/customer/:id", async (req, res) => {
    try {
        const customer = await dbService.getCustomer(req.params.id);
        if (!customer) {
            return res.status(404).json({ error: "Customer not found" });
        }
        res.json(customer);
    } catch (err) {
        sendError(res, err);
    }
});

// Body: { "customerId": 1, "firstName": "...", ... }
app.put("/customer/update", async (req, res) => {
    try {
        const customer = await dbService.updateCustomer(req.body);
        bus.publish("customer_updated", dbService.toEvent(customer));
        res.json(customer);
    } catch (err) {
        sendError(res, err);
    }
});

app.delete("/customer/:id", async (req, res) => {
    try {
        await dbService.deleteCustomer(req.params.id);
        bus.publish("customer_deleted", { customerId: Number(req.params.id) });
        res.json({ customerId: Number(req.params.id), deleted: true });
    } catch (err) {
        sendError(res, err);
    }
});

// ===== External customer system (ad hoc integration) =====
// Run the import now (normally it runs every night)
app.post("/customer/import", async (req, res) => {
    try {
        res.json(await customerImport.runImport("manual"));
    } catch (err) {
        sendError(res, err);
    }
});

// Result of the last import
app.get("/customer/import/last", (req, res) => {
    res.json(customerImport.getLastImport() || { status: "no import has run yet" });
});

// Re-announce all customers (re-syncs the replica in the order service)
app.post("/customer/republish", async (req, res) => {
    try {
        const customers = await dbService.getAllCustomers();
        for (const customer of customers) {
            bus.publish("customer_created", dbService.toEvent(customer));
        }
        res.json({ republished: customers.length });
    } catch (err) {
        sendError(res, err);
    }
});

// ===== Track & support (FR6, FR7, FR10) =====
app.get("/customer/:id/orders", async (req, res) => {
    try {
        res.json(await dbService.getOrdersByCustomerId(req.params.id));
    } catch (err) {
        sendError(res, err);
    }
});

app.get("/customer/:id/notifications", async (req, res) => {
    try {
        res.json(await dbService.getNotifications(req.params.id));
    } catch (err) {
        sendError(res, err);
    }
});

app.get("/order/:orderId/status", async (req, res) => {
    try {
        const order = await dbService.getOrderStatus(req.params.orderId);
        if (!order) {
            return res.status(404).json({ error: "Order not found (yet)" });
        }
        res.json(order);
    } catch (err) {
        sendError(res, err);
    }
});

// ===== Support tickets =====
// Body: { "customerId": 1, "orderId": 1, "subject": "...", "message": "..." }
app.post("/ticket/create", async (req, res) => {
    try {
        res.status(201).json(await dbService.createTicket(req.body));
    } catch (err) {
        sendError(res, err);
    }
});

app.get("/ticket", async (req, res) => {
    try {
        res.json(await dbService.getAllTickets());
    } catch (err) {
        sendError(res, err);
    }
});

app.get("/ticket/:id", async (req, res) => {
    try {
        const ticket = await dbService.getTicket(req.params.id);
        if (!ticket) {
            return res.status(404).json({ error: "Ticket not found" });
        }
        res.json(ticket);
    } catch (err) {
        sendError(res, err);
    }
});

app.get("/customer/:id/tickets", async (req, res) => {
    try {
        res.json(await dbService.getTicketsByCustomerId(req.params.id));
    } catch (err) {
        sendError(res, err);
    }
});

// Body: { "response": "..." }
app.put("/ticket/:id/answer", async (req, res) => {
    try {
        res.json(await dbService.answerTicket(req.params.id, req.body.response));
    } catch (err) {
        sendError(res, err);
    }
});

app.put("/ticket/:id/close", async (req, res) => {
    try {
        res.json(await dbService.closeTicket(req.params.id));
    } catch (err) {
        sendError(res, err);
    }
});

// Audit log (import results etc.)
app.get("/event", async (req, res) => {
    try {
        res.json(await dbService.getEventLogs());
    } catch (err) {
        sendError(res, err);
    }
});

// ===== Start =====
async function start() {
    await bus.connect(SERVICE, "customer_service", SUBSCRIPTIONS, handleEvent);
    customerImport.start();
    app.listen(PORT, "0.0.0.0", () => console.log(`[${SERVICE}] Running on 0.0.0.0:${PORT}`));
}

start();
