const db = require("./dbRepository");

// CQRS read side: one projection method per event. Each method does exactly one
// thing to the read model, so you can follow which event changes what.
module.exports = {
    // ===== Queries =====
    async getOrder(orderId) {
        return db.getOrder(orderId);
    },

    async getAllOrders() {
        return db.getAllOrders();
    },

    async getOrdersByCustomer(customerId) {
        return db.getOrdersByCustomer(customerId);
    },

    // ===== Projections =====

    // order_created -> add the order to the read model (denormalised: lines as JSON)
    async projectOrderCreated(data) {
        const products = data.products || [];
        await db.upsertOrder({
            orderId: data.orderId,
            customerId: data.customerId,
            orderStatus: data.orderStatus,
            paymentMethod: data.paymentMethod,
            totalAmount: data.totalAmount,
            itemCount: products.reduce((sum, p) => sum + Number(p.amount || 0), 0),
            products: products,
            createdAt: data.createdAt ? new Date(data.createdAt) : new Date()
        });
    },

    // order_status_updated -> change the status in the read model
    async projectStatusUpdated(data) {
        await db.updateStatus(data.orderId, data.orderStatus);
    }
};
