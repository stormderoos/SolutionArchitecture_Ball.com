const db = require("./db");

// Data access for the order READ side (CQRS). Everything here reads from or
// writes to the OrderView projection in OrderServiceReadDB. This service never
// touches the write side's database.
module.exports = {
    // ===== Queries =====
    async getOrder(orderId) {
        const [rows] = await db.query("SELECT * FROM OrderView WHERE orderId = ?", [orderId]);
        return rows[0] || null;
    },

    async getAllOrders() {
        const [rows] = await db.query("SELECT * FROM OrderView ORDER BY orderId DESC");
        return rows;
    },

    async getOrdersByCustomer(customerId) {
        const [rows] = await db.query("SELECT * FROM OrderView WHERE customerId = ? ORDER BY orderId DESC", [customerId]);
        return rows;
    },

    // ===== Projection writes (idempotent: an event can arrive more than once) =====
    async upsertOrder(order) {
        await db.query(
            "INSERT INTO OrderView (orderId, customerId, orderStatus, paymentMethod, totalAmount, itemCount, products, createdAt, updatedAt) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON DUPLICATE KEY UPDATE customerId = VALUES(customerId), paymentMethod = VALUES(paymentMethod), " +
            "totalAmount = VALUES(totalAmount), itemCount = VALUES(itemCount), products = VALUES(products), createdAt = VALUES(createdAt)",
            [
                order.orderId,
                order.customerId,
                order.orderStatus,
                order.paymentMethod,
                order.totalAmount,
                order.itemCount,
                JSON.stringify(order.products),
                order.createdAt,
                new Date()
            ]
        );
    },

    async updateStatus(orderId, orderStatus) {
        await db.query(
            "UPDATE OrderView SET orderStatus = ?, updatedAt = ? WHERE orderId = ?",
            [orderStatus, new Date(), orderId]
        );
    }
};
