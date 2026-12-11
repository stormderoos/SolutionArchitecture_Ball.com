// Payment service
// Supports forward-pay (pay before shipping) and after-pay (invoice).
// Flow: order_created -> register a pending payment
//       stock_reserved -> settle it -> publish payment_completed / payment_deferred
//       order_cancelled -> refund or cancel
const express = require("express");
const bus = require("./messageBus");
const pool = require("./db");
const dbService = require("./dbService");

const SERVICE = "PaymentService";
const PORT = 5001;

const SUBSCRIPTIONS = ["order_created", "stock_reserved", "order_cancelled"];

// ===== Incoming events =====
async function handleEvent(event, data) {
    // Replayed history (used to rebuild read models) must not trigger payments
    if (data.replay) {
        return;
    }

    if (event === "order_created") {
        await dbService.registerOrder(data);
    } else if (event === "stock_reserved") {
        const payment = await dbService.settle(data.orderId);
        if (payment && payment.status === "Paid") {
            bus.publish("payment_completed", { orderId: payment.orderId, method: payment.method, amount: Number(payment.amount) });
        } else if (payment && payment.status === "Invoiced") {
            bus.publish("payment_deferred", { orderId: payment.orderId, method: payment.method, amount: Number(payment.amount) });
        }
    } else if (event === "order_cancelled") {
        const payment = await dbService.cancel(data.orderId);
        if (payment && payment.status === "Refunded") {
            bus.publish("payment_refunded", { orderId: payment.orderId, amount: Number(payment.amount) });
        }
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

// NFR8: health check
app.get("/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");
        res.json({ service: SERVICE, status: "ok", database: "up", messageBus: bus.isConnected() ? "up" : "down" });
    } catch (err) {
        res.status(503).json({ service: SERVICE, status: "error", error: err.message });
    }
});

// All payments
app.get("/payments", async (req, res) => {
    try {
        res.json(await dbService.getPayments());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// The payment of one order
app.get("/payment/:orderId", async (req, res) => {
    try {
        const payment = await dbService.getPaymentByOrderId(req.params.orderId);
        if (!payment) {
            return res.status(404).json({ error: "No payment for this order (yet)" });
        }
        res.json(payment);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// After-pay: the customer pays the invoice
app.post("/payment/:orderId/pay", async (req, res) => {
    try {
        const payment = await dbService.payInvoice(req.params.orderId);
        bus.publish("payment_completed", { orderId: payment.orderId, method: payment.method, amount: Number(payment.amount) });
        res.json(payment);
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// ===== Start =====
async function start() {
    await bus.connect(SERVICE, "payment_service", SUBSCRIPTIONS, handleEvent);
    app.listen(PORT, "0.0.0.0", () => console.log(`[${SERVICE}] Running on 0.0.0.0:${PORT}`));
}

start();
