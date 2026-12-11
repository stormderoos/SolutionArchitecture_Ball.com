const db = require("./dbRepository");

// Payment rules. A payment belongs to exactly one order and goes through:
//   Pending -> Paid      (forward-pay: the customer pays before shipping)
//   Pending -> Invoiced  (after-pay: an invoice is sent, paid later) -> Paid
//   Paid -> Refunded / Pending|Invoiced -> Cancelled (when the order is cancelled)
module.exports = {
    // order_created: remember what has to be paid (no money moves yet)
    async registerOrder(order) {
        await db.createPendingPayment({
            orderId: order.orderId,
            customerId: order.customerId,
            method: order.paymentMethod === "after" ? "after" : "forward",
            amount: order.totalAmount
        });
    },

    // stock_reserved: settle the payment. Returns the resulting payment, or null
    // if there was nothing to do (already handled -> idempotent).
    async settle(orderId) {
        const payment = await db.getPaymentByOrderId(orderId);
        if (!payment) {
            throw new Error(`No payment registered for order ${orderId}`);
        }
        if (payment.status !== "Pending") {
            return null;
        }

        // Forward-pay: in this demo the payment provider always approves
        const newStatus = payment.method === "forward" ? "Paid" : "Invoiced";
        await db.updateStatus(orderId, newStatus);
        return { ...payment, status: newStatus };
    },

    // The customer pays an after-pay invoice
    async payInvoice(orderId) {
        const payment = await db.getPaymentByOrderId(orderId);
        if (!payment) {
            const error = new Error(`No payment for order ${orderId}`);
            error.status = 404;
            throw error;
        }
        if (payment.status !== "Invoiced") {
            const error = new Error(`Only an invoiced payment can be paid (current status: ${payment.status})`);
            error.status = 409;
            throw error;
        }
        await db.updateStatus(orderId, "Paid");
        return { ...payment, status: "Paid" };
    },

    // order_cancelled: refund what was paid, cancel what was not
    async cancel(orderId) {
        const payment = await db.getPaymentByOrderId(orderId);
        if (!payment || ["Refunded", "Cancelled"].includes(payment.status)) {
            return null;
        }
        const newStatus = payment.status === "Paid" ? "Refunded" : "Cancelled";
        await db.updateStatus(orderId, newStatus);
        return { ...payment, status: newStatus };
    },

    async getPaymentByOrderId(orderId) {
        return db.getPaymentByOrderId(orderId);
    },

    async getPayments() {
        return db.getPayments();
    }
};
