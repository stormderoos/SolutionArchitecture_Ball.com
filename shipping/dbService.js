const crypto = require("crypto");
const db = require("./dbRepository");

function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

// Shipment status: Awaiting package -> Shipped -> Delivered  (or Cancelled)
module.exports = {
    // order_created: prepare a shipment, it waits for the package
    async prepareShipment(orderId, customerId) {
        await db.createAwaitingShipment(orderId, customerId);
    },

    // FR5: ask every carrier for a price and pick the cheapest one
    async getQuotes() {
        const carriers = await db.getAllCarriers();
        if (carriers.length < 3) {
            throw new Error(`At least 3 carriers are required to compare prices, found ${carriers.length}`);
        }
        return carriers.map((c) => ({ carrierId: c.carrierId, name: c.name, price: Number(c.pricePerShipment) }));
    },

    // order_packed: choose the cheapest carrier and ship. Returns null if already handled.
    async dispatch(orderId, packageWeight) {
        const shipment = await db.getShipmentByOrderId(orderId);
        if (!shipment) {
            throw new Error(`No shipment prepared for order ${orderId}`);
        }
        if (shipment.status !== "Awaiting package") {
            return null;
        }

        const quotes = await this.getQuotes();
        const cheapest = quotes.reduce((best, q) => (q.price < best.price ? q : best));
        const trackingCode = "BALL-" + crypto.randomUUID().replace(/-/g, "").substring(0, 10).toUpperCase();

        await db.dispatch(shipment.shipmentId, cheapest.carrierId, trackingCode, packageWeight, cheapest.price);
        await db.createEventLog(
            "Carrier selected",
            `Order ${orderId}: compared ${quotes.map((q) => `${q.name} €${q.price}`).join(", ")} -> chose ${cheapest.name}`
        );

        return { shipmentId: shipment.shipmentId, orderId: Number(orderId), carrier: cheapest.name, shippingCost: cheapest.price, trackingCode, quotes };
    },

    // The carrier reports the package as delivered
    async markDelivered(shipmentId) {
        const shipment = await db.getShipment(shipmentId);
        if (!shipment) {
            throw httpError(404, "Shipment not found");
        }
        if (shipment.status !== "Shipped") {
            throw httpError(409, `Only a shipped shipment can be delivered (current status: ${shipment.status})`);
        }
        await db.markDelivered(shipmentId);
        await db.createEventLog("Shipment delivered", `Shipment ${shipmentId} for order ${shipment.orderId} delivered`);
        return { ...shipment, status: "Delivered" };
    },

    // order_cancelled: cancel the shipment if it has not left yet
    async cancel(orderId) {
        const shipment = await db.getShipmentByOrderId(orderId);
        if (shipment && shipment.status === "Awaiting package") {
            await db.markCancelled(shipment.shipmentId);
            await db.createEventLog("Shipment cancelled", `Shipment for order ${orderId} cancelled`);
        }
    },

    async getShipment(shipmentId) {
        return db.getShipment(shipmentId);
    },

    async getShipmentByOrderId(orderId) {
        return db.getShipmentByOrderId(orderId);
    },

    async getAllShipments() {
        return db.getAllShipments();
    },

    async getEventLogs() {
        return db.getEventLogs();
    }
};
