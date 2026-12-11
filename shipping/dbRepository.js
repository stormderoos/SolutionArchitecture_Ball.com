const db = require("./db");

module.exports = {
    // ===== Carriers =====
    async getAllCarriers() {
        const [rows] = await db.query("SELECT * FROM Carrier ORDER BY pricePerShipment ASC");
        return rows;
    },

    // ===== Shipments =====
    // Idempotent: one shipment per order (UNIQUE orderId)
    async createAwaitingShipment(orderId, customerId) {
        await db.query(
            "INSERT IGNORE INTO Shipment (orderId, customerId, status, createdAt) VALUES (?, ?, 'Awaiting package', ?)",
            [orderId, customerId, new Date()]
        );
    },

    async dispatch(shipmentId, carrierId, trackingCode, packageWeight, shippingCost) {
        await db.query(
            "UPDATE Shipment SET status = 'Shipped', carrierId = ?, trackingCode = ?, packageWeight = ?, shippingCost = ?, shippedAt = ? WHERE shipmentId = ?",
            [carrierId, trackingCode, packageWeight, shippingCost, new Date(), shipmentId]
        );
    },

    async markDelivered(shipmentId) {
        await db.query("UPDATE Shipment SET status = 'Delivered', deliveredAt = ? WHERE shipmentId = ?", [new Date(), shipmentId]);
    },

    async markCancelled(shipmentId) {
        await db.query("UPDATE Shipment SET status = 'Cancelled' WHERE shipmentId = ?", [shipmentId]);
    },

    async getShipment(shipmentId) {
        const [rows] = await db.query(
            "SELECT s.*, c.name AS carrierName FROM Shipment s LEFT JOIN Carrier c ON c.carrierId = s.carrierId WHERE s.shipmentId = ?",
            [shipmentId]
        );
        return rows[0] || null;
    },

    async getShipmentByOrderId(orderId) {
        const [rows] = await db.query(
            "SELECT s.*, c.name AS carrierName FROM Shipment s LEFT JOIN Carrier c ON c.carrierId = s.carrierId WHERE s.orderId = ?",
            [orderId]
        );
        return rows[0] || null;
    },

    async getAllShipments() {
        const [rows] = await db.query(
            "SELECT s.*, c.name AS carrierName FROM Shipment s LEFT JOIN Carrier c ON c.carrierId = s.carrierId ORDER BY s.shipmentId DESC"
        );
        return rows;
    },

    // ===== Audit log =====
    async createEventLog(name, description) {
        await db.query("INSERT INTO EventLogs (name, description, date) VALUES (?, ?, ?)", [name, description, new Date()]);
    },

    async getEventLogs() {
        const [rows] = await db.query("SELECT * FROM EventLogs ORDER BY eventLogsId DESC");
        return rows;
    }
};
