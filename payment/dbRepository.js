const db = require("./db");

module.exports = {
    // Create a pending payment. Idempotent thanks to the UNIQUE key on orderId:
    // a second delivery of the same order_created event changes nothing.
    async createPendingPayment(payment) {
        await db.query(
            "INSERT IGNORE INTO Payment (orderId, customerId, method, amount, status, createdAt) VALUES (?, ?, ?, ?, 'Pending', ?)",
            [payment.orderId, payment.customerId, payment.method, payment.amount, new Date()]
        );
    },

    async getPaymentByOrderId(orderId) {
        const [rows] = await db.query("SELECT * FROM Payment WHERE orderId = ?", [orderId]);
        return rows[0] || null;
    },

    async getPayments() {
        const [rows] = await db.query("SELECT * FROM Payment ORDER BY paymentId DESC");
        return rows;
    },

    async updateStatus(orderId, status) {
        await db.query("UPDATE Payment SET status = ?, updatedAt = ? WHERE orderId = ?", [status, new Date(), orderId]);
    }
};
