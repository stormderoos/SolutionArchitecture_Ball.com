// Order service - WRITE side (commands) of the order context.
// - Accepts commands (place / cancel an order)
// - Stores every change as an event in the event store (event sourcing)
// - Publishes domain events; the read side (orderRead) projects them (CQRS)
// - Reacts to events from other contexts to move the order through its lifecycle
const express = require("express");
const bus = require("./messageBus");
const pool = require("./db");
const dbService = require("./dbService");

const SERVICE = "OrderService";
const PORT = 5000;

// Events this service subscribes to
const SUBSCRIPTIONS = [
    // Replicas of upstream contexts
    "customer_created",
    "customer_updated",
    "customer_deleted",
    "product_created",
    "product_updated",
    // Progress of the order in other contexts (see dbService.EVENT_TO_STATUS)
    ...Object.keys(dbService.EVENT_TO_STATUS)
];

// ===== Incoming events =====
async function handleEvent(event, data) {
    switch (event) {
        case "customer_created":
        case "customer_updated":
            await dbService.upsertCustomer(data);
            return;
        case "customer_deleted":
            await dbService.deactivateCustomer(data.customerId);
            return;
        case "product_created":
        case "product_updated":
            await dbService.upsertProduct(data);
            return;
        default:
            // A step in another context finished -> move the order forward
            await applyStatus(data.orderId, dbService.EVENT_TO_STATUS[event], data.reason || event);
    }
}

// Change the status and announce it (only if the change was actually applied)
async function applyStatus(orderId, newStatus, reason) {
    const result = await dbService.changeStatus(orderId, newStatus, reason);
    if (!result.applied) {
        return result;
    }

    // For the read models (orderRead, customer service)
    bus.publish("order_status_updated", {
        orderId: Number(orderId),
        customerId: result.order.customerId,
        orderStatus: newStatus,
        previousStatus: result.previousStatus
    });

    // Domain event so payment, warehouse and shipping can undo their part
    if (newStatus === dbService.CANCELLED) {
        bus.publish("order_cancelled", { orderId: Number(orderId), reason: reason });
    }

    return result;
}

// ===== HTTP API (commands) =====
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

// NFR8: health check (database + message bus)
app.get("/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");
        res.json({ service: SERVICE, status: "ok", database: "up", messageBus: bus.isConnected() ? "up" : "down" });
    } catch (err) {
        res.status(503).json({ service: SERVICE, status: "error", error: err.message });
    }
});

// Place an order
// Body: { "customerId": 1, "paymentMethod": "forward" | "after", "products": [{ "productId": 1, "amount": 2 }] }
app.post("/order", async (req, res) => {
    try {
        const order = await dbService.placeOrder(req.body);
        bus.publish("order_created", order);
        res.status(201).json(order);
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// Cancel an order (allowed until it has been shipped)
app.post("/order/:id/cancel", async (req, res) => {
    try {
        const result = await applyStatus(req.params.id, dbService.CANCELLED, "Cancelled by customer");
        if (!result.applied) {
            return res.status(409).json({ error: `Order cannot be cancelled in status '${result.order.orderStatus}'` });
        }
        res.json(result.order);
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// Event sourcing: the event stream of an order plus the state rebuilt from it
app.get("/order/:id/history", async (req, res) => {
    try {
        res.json(await dbService.getOrderHistory(req.params.id));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Event sourcing: replay the whole event store onto the bus so the read models
// can be rebuilt from scratch. Messages are marked "replay: true" so services
// with side effects (payment, warehouse, shipping, notifications) ignore them.
app.post("/order/replay", async (req, res) => {
    try {
        const events = await dbService.getAllOrderEvents();
        for (const ev of events) {
            const data = typeof ev.data === "string" ? JSON.parse(ev.data) : (ev.data || {});
            if (ev.eventType === "OrderCreated") {
                bus.publish("order_created", { ...data, orderId: ev.orderId, replay: true });
            } else if (ev.eventType === "OrderStatusChanged") {
                bus.publish("order_status_updated", { orderId: ev.orderId, orderStatus: data.orderStatus, previousStatus: data.previousStatus, replay: true });
            }
        }
        res.json({ replayed: events.length });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ===== Start =====
async function start() {
    await bus.connect(SERVICE, "order_service", SUBSCRIPTIONS, handleEvent);
    app.listen(PORT, "0.0.0.0", () => console.log(`[${SERVICE}] Running on 0.0.0.0:${PORT}`));
}

start();
