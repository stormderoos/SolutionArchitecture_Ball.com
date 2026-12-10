// Catalog service - upstream owner of products and suppliers.
// It only PUBLISHES events (product_created, product_updated, supplier_registered,
// supplier_verified); it does not need events from other services.
const express = require("express");
const bus = require("./messageBus");
const pool = require("./db");
const dbService = require("./dbService");

const SERVICE = "CatalogService";
const PORT = process.env.PORT || 5000;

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

// NFR8: health check
app.get("/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");
        res.json({ service: SERVICE, status: "ok", database: "up", messageBus: bus.isConnected() ? "up" : "down" });
    } catch (err) {
        res.status(503).json({ service: SERVICE, status: "error", error: err.message });
    }
});

// ===== Products =====
app.get("/products", async (req, res) => {
    try {
        res.json(await dbService.getAllProducts());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get("/products/:id", async (req, res) => {
    try {
        res.json(await dbService.getProduct(req.params.id));
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// A (verified) supplier adds a product.
// Body: { "supplierId": 1, "name": "...", "price": 19.99, "weight": 0.5, "initialStock": 30, ... }
app.post("/products", async (req, res) => {
    try {
        const product = await dbService.createProduct(req.body);
        bus.publish("product_created", product);
        res.status(201).json(product);
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

app.put("/products/:id", async (req, res) => {
    try {
        const product = await dbService.updateProduct(req.params.id, req.body);
        bus.publish("product_updated", product);
        res.json(product);
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// ===== Suppliers =====
app.get("/suppliers", async (req, res) => {
    try {
        res.json(await dbService.getAllSuppliersWithProducts());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Register a new supplier (starts unverified). Body: { "name": "..." }
app.post("/suppliers", async (req, res) => {
    try {
        const supplier = await dbService.createSupplier(req.body);
        bus.publish("supplier_registered", supplier);
        res.status(201).json(supplier);
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

app.put("/suppliers/:id", async (req, res) => {
    try {
        res.json(await dbService.updateSupplier(req.params.id, req.body));
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// FR9: verify a supplier so it may add products
app.post("/suppliers/:id/verify", async (req, res) => {
    try {
        const { supplier, changed } = await dbService.verifySupplier(req.params.id);
        if (changed) {
            bus.publish("supplier_verified", supplier);
        }
        res.json(supplier);
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// ===== Start =====
async function start() {
    // The catalog only publishes, so it has no queue of its own
    await bus.connect(SERVICE, null, [], null);
    app.listen(PORT, "0.0.0.0", () => console.log(`[${SERVICE}] Running on 0.0.0.0:${PORT}`));
}

start();
