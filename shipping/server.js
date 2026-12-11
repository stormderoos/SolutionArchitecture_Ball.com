// Shipping service
// Flow: order_created   -> prepare a shipment (waits for the package)
//       order_packed    -> compare carriers, pick the cheapest (FR5) -> shipment_dispatched
//       PUT /shipment/:id/deliver (carrier) -> shipment_delivered
//       order_cancelled -> cancel the shipment if it has not left yet
const express = require("express");
const bus = require("./messageBus");
const pool = require("./db");
const dbService = require("./dbService");

const SERVICE = "ShippingService";
const PORT = 5004;

const SUBSCRIPTIONS = ["order_created", "order_packed", "order_cancelled"];

// ===== Incoming events =====
async function handleEvent(event, data) {
    if (data.replay) {
        return;
    }

    if (event === "order_created") {
        await dbService.prepareShipment(data.orderId, data.customerId);
    } else if (event === "order_packed") {
        const shipment = await dbService.dispatch(data.orderId, data.weight);
        if (shipment) {
            bus.publish("shipment_dispatched", shipment);
        }
    } else if (event === "order_cancelled") {
        await dbService.cancel(data.orderId);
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

// The price quotes of all carriers (FR5)
app.get("/carrier", async (req, res) => {
    try {
        res.json(await dbService.getQuotes());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get("/shipment", async (req, res) => {
    try {
        res.json(await dbService.getAllShipments());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get("/shipment/order/:orderId", async (req, res) => {
    try {
        const shipment = await dbService.getShipmentByOrderId(req.params.orderId);
        if (!shipment) {
            return res.status(404).json({ error: "No shipment for this order (yet)" });
        }
        res.json(shipment);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get("/shipment/:id", async (req, res) => {
    try {
        const shipment = await dbService.getShipment(req.params.id);
        if (!shipment) {
            return res.status(404).json({ error: "Shipment not found" });
        }
        res.json(shipment);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// The carrier delivered the package
app.put("/shipment/:id/deliver", async (req, res) => {
    try {
        const shipment = await dbService.markDelivered(req.params.id);
        bus.publish("shipment_delivered", { orderId: shipment.orderId, shipmentId: shipment.shipmentId });
        res.json(shipment);
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// Audit log (which carriers were compared, etc.)
app.get("/event", async (req, res) => {
    try {
        res.json(await dbService.getEventLogs());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ===== Start =====
async function start() {
    await bus.connect(SERVICE, "shipping_service", SUBSCRIPTIONS, handleEvent);
    app.listen(PORT, "0.0.0.0", () => console.log(`[${SERVICE}] Running on 0.0.0.0:${PORT}`));
}

start();
