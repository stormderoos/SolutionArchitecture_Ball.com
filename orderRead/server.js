// Order read service - READ side (queries) of the order context (CQRS).
// It has its own database (OrderServiceReadDB) that is filled ONLY by projecting
// the events the write side publishes. All queries read from that projection.
const express = require("express");
const bus = require("./messageBus");
const pool = require("./db");
const dbService = require("./dbService");

const SERVICE = "OrderReadService";
const PORT = 5010;

const SUBSCRIPTIONS = ["order_created", "order_status_updated"];

// ===== Incoming events -> projections =====
async function handleEvent(event, data) {
    if (event === "order_created") {
        await dbService.projectOrderCreated(data);
    } else if (event === "order_status_updated") {
        await dbService.projectStatusUpdated(data);
    }
}

// ===== HTTP API (queries only) =====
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

// All orders (optionally ?customerId=1)
app.get("/order", async (req, res) => {
    try {
        const orders = req.query.customerId
            ? await dbService.getOrdersByCustomer(req.query.customerId)
            : await dbService.getAllOrders();
        res.json(orders);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// One order
app.get("/order/:id", async (req, res) => {
    try {
        const order = await dbService.getOrder(req.params.id);
        if (!order) {
            return res.status(404).json({ error: "Order not found (yet) in the read model" });
        }
        res.json(order);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ===== Start =====
async function start() {
    await bus.connect(SERVICE, "order_read_service", SUBSCRIPTIONS, handleEvent);
    app.listen(PORT, "0.0.0.0", () => console.log(`[${SERVICE}] Running on 0.0.0.0:${PORT}`));
}

start();
