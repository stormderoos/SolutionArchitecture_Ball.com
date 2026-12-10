// Warehouse service - owns the stock, pick lists and packages.
// Flow: order_created     -> reserve stock -> stock_reserved / stock_reservation_failed
//       payment_completed  / payment_deferred -> start picking -> picking_started
//       POST /package (employee) -> order_packed
//       order_cancelled    -> release reserved stock
const express = require("express");
const bus = require("./messageBus");
const pool = require("./db");
const dbService = require("./dbService");

const SERVICE = "WarehouseService";
const PORT = 5100;

const SUBSCRIPTIONS = [
    "product_created",
    "product_updated",
    "order_created",
    "payment_completed",
    "payment_deferred",
    "order_cancelled"
];

// ===== Incoming events =====
async function handleEvent(event, data) {
    if (data.replay) {
        return;
    }

    switch (event) {
        case "product_created":
            await dbService.addProduct(data);
            break;

        case "product_updated":
            await dbService.updateProductInfo(data);
            break;

        case "order_created": {
            const lines = data.products.map((p) => ({ productId: p.productId, amount: p.amount }));
            const result = await dbService.reserveStock(data.orderId, lines);
            if (result && result.reserved) {
                bus.publish("stock_reserved", { orderId: data.orderId, products: lines });
            } else if (result) {
                bus.publish("stock_reservation_failed", { orderId: data.orderId, reason: result.reason });
            }
            break;
        }

        // Forward-pay: paid. After-pay: invoice sent. Either way we may start picking.
        case "payment_completed":
        case "payment_deferred": {
            const pickList = await dbService.startPicking(data.orderId);
            if (pickList) {
                bus.publish("picking_started", {
                    orderId: data.orderId,
                    pickList: pickList.map((l) => ({ productId: l.productId, name: l.name, location: l.location, amount: l.amount }))
                });
            }
            break;
        }

        case "order_cancelled":
            if (await dbService.releaseStock(data.orderId)) {
                bus.publish("stock_released", { orderId: data.orderId });
            }
            break;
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

// Stock per product
app.get("/items", async (req, res) => {
    try {
        res.json(await dbService.getProducts());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Supplier delivered extra stock. Body: { "amount": 25 }
app.post("/items/:productId/restock", async (req, res) => {
    try {
        await dbService.restock(req.params.productId, Number(req.body.amount));
        res.json({ productId: Number(req.params.productId), added: Number(req.body.amount) });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// FR4: pick lists (product, amount, location)
app.get("/picklists", async (req, res) => {
    try {
        res.json(await dbService.getAllPickLists());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get("/picklists/:orderId", async (req, res) => {
    try {
        const pickList = await dbService.getPickList(req.params.orderId);
        if (pickList.length === 0) {
            return res.status(404).json({ error: "No pick list for this order (yet)" });
        }
        res.json(pickList);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Warehouse employee packed the order. Body: { "orderId": 1 }
app.post("/package", async (req, res) => {
    try {
        const pkg = await dbService.packOrder(req.body.orderId);
        bus.publish("order_packed", pkg);
        res.status(201).json(pkg);
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// ===== Start =====
async function start() {
    await bus.connect(SERVICE, "warehouse_service", SUBSCRIPTIONS, handleEvent);
    app.listen(PORT, "0.0.0.0", () => console.log(`[${SERVICE}] Running on 0.0.0.0:${PORT}`));
}

start();
