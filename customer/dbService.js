const db = require("./dbRepository");

function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

module.exports = {
    // The public shape of a customer in events (published language)
    toEvent(customer) {
        return {
            customerId: customer.customerId,
            name: [customer.firstName, customer.lastName].filter(Boolean).join(" "),
            companyName: customer.companyName || null,
            address: customer.address || null,
            phoneNumber: customer.phoneNumber || null
        };
    },

    // ===== Customers =====
    async createCustomer(customer) {
        if (!customer.firstName || !customer.lastName) {
            throw httpError(400, "firstName and lastName are required");
        }
        return db.createCustomer({ ...customer, source: "manual" });
    },

    async getCustomer(customerId) {
        return db.getCustomer(customerId);
    },

    async getAllCustomers() {
        return db.getAllCustomers();
    },

    async updateCustomer(customer) {
        if (!customer.customerId || !(await db.getCustomer(customer.customerId))) {
            throw httpError(404, `Customer ${customer.customerId} not found`);
        }
        return db.updateCustomer(customer);
    },

    async deleteCustomer(customerId) {
        try {
            return await db.deleteCustomer(customerId);
        } catch (error) {
            if (error.code === "ER_ROW_IS_REFERENCED_2") {
                throw httpError(409, "Customer has orders or tickets and cannot be deleted");
            }
            throw error;
        }
    },

    // Idempotent receiver for the CSV import: skip customers we already know
    async importCustomer(customer) {
        const existing = await db.findCustomerByImportKey(
            customer.companyName,
            customer.firstName,
            customer.lastName,
            customer.phoneNumber
        );
        if (existing) {
            return { customer: existing, imported: false };
        }
        return { customer: await db.createCustomer(customer), imported: true };
    },

    // ===== Order tracking view (FR6, FR10) =====
    async trackNewOrder(order) {
        const customer = await db.getCustomer(order.customerId);
        if (!customer) {
            throw new Error(`Order ${order.orderId} refers to unknown customer ${order.customerId}`);
        }
        await db.upsertCustomerOrder(order);
    },

    async updateOrderStatus(orderId, orderStatus) {
        await db.updateCustomerOrderStatus(orderId, orderStatus);
    },

    async setShipmentInfo(orderId, carrier, trackingCode) {
        await db.setShipmentInfo(orderId, carrier, trackingCode);
    },

    async getOrdersByCustomerId(customerId) {
        return db.getOrdersByCustomerId(customerId);
    },

    async getOrderStatus(orderId) {
        return db.getCustomerOrderByOrderId(orderId);
    },

    // ===== Notifications (FR7) =====
    // In this demo "sending" means storing the message and logging it; a real
    // system would hand it to an e-mail/SMS provider here. Sent once per type.
    async notify(customerId, orderId, type, message) {
        if (await db.findNotification(orderId, type)) {
            return;
        }
        await db.createNotification({ customerId, orderId, type, message });
        console.log(`[Notification] to customer ${customerId}: ${message}`);
    },

    async getNotifications(customerId) {
        return db.getNotificationsByCustomerId(customerId);
    },

    // ===== Tickets =====
    async createTicket(ticket) {
        const customer = await db.getCustomer(ticket.customerId);
        if (!customer) {
            throw httpError(400, `Cannot create ticket: customer ${ticket.customerId} does not exist`);
        }
        if (!ticket.subject || !ticket.message) {
            throw httpError(400, "subject and message are required");
        }
        return db.createTicket(ticket);
    },

    async getTicket(ticketId) {
        return db.getTicket(ticketId);
    },

    async getTicketsByCustomerId(customerId) {
        return db.getTicketsByCustomerId(customerId);
    },

    async getAllTickets() {
        return db.getAllTickets();
    },

    async answerTicket(ticketId, response) {
        return db.answerTicket(ticketId, response);
    },

    async closeTicket(ticketId) {
        return db.closeTicket(ticketId);
    },

    // ===== Audit log =====
    async createEventLog(name, description) {
        return db.createEventLog({ name, description, date: new Date() });
    },

    async getEventLogs() {
        return db.getEventLogs();
    }
};
