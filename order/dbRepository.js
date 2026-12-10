const db = require("./db");

// Data access for the order WRITE side. Only plain SQL lives here; the business
// rules are in dbService.js.
module.exports = {
    // Run several statements as one transaction. Used so that the event store
    // (source of truth) and the snapshot can never get out of step.
    async withTransaction(work) {
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const result = await work(connection);
            await connection.commit();
            return result;
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    },

    // ===== Customer replica (fed by customer events) =====
    async upsertCustomer(customer) {
        await db.query(
            "INSERT INTO Customer (customerId, name, address, phoneNumber, active) VALUES (?, ?, ?, ?, TRUE) " +
            "ON DUPLICATE KEY UPDATE name = VALUES(name), address = VALUES(address), phoneNumber = VALUES(phoneNumber), active = TRUE",
            [customer.customerId, customer.name, customer.address, customer.phoneNumber]
        );
    },

    async deactivateCustomer(customerId) {
        await db.query("UPDATE Customer SET active = FALSE WHERE customerId = ?", [customerId]);
    },

    async getCustomer(customerId) {
        const [rows] = await db.query("SELECT * FROM Customer WHERE customerId = ?", [customerId]);
        return rows[0] || null;
    },

    // ===== Product replica (fed by catalog events) =====
    async upsertProduct(product) {
        await db.query(
            "INSERT INTO Product (productId, name, description, price) VALUES (?, ?, ?, ?) " +
            "ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), price = VALUES(price)",
            [product.productId, product.name, product.description ?? null, product.price ?? 0]
        );
    },

    async getProductsByIds(productIds) {
        if (productIds.length === 0) {
            return [];
        }
        const [rows] = await db.query("SELECT * FROM Product WHERE productId IN (?)", [productIds]);
        return rows;
    },

    // ===== Order snapshot =====
    async insertOrder(connection, order) {
        const [result] = await connection.query(
            "INSERT INTO Orders (customerId, orderStatus, paymentMethod, totalAmount, createdAt) VALUES (?, ?, ?, ?, ?)",
            [order.customerId, order.orderStatus, order.paymentMethod, order.totalAmount, order.createdAt]
        );
        return result.insertId;
    },

    async insertOrderLine(connection, orderId, line) {
        await connection.query(
            "INSERT INTO OrderProduct (orderId, productId, amount, unitPrice) VALUES (?, ?, ?, ?)",
            [orderId, line.productId, line.amount, line.unitPrice]
        );
    },

    async updateOrderStatus(connection, orderId, orderStatus) {
        await connection.query("UPDATE Orders SET orderStatus = ? WHERE orderId = ?", [orderStatus, orderId]);
    },

    // ===== Event store (append-only) =====
    async appendOrderEvent(connection, orderId, eventType, data) {
        await connection.query(
            "INSERT INTO OrderEvents (orderId, eventType, data, createdAt) VALUES (?, ?, ?, ?)",
            [orderId, eventType, JSON.stringify(data ?? {}), new Date()]
        );
    },

    // The full, ordered event stream of one order
    async getOrderEvents(orderId) {
        const [rows] = await db.query(
            "SELECT * FROM OrderEvents WHERE orderId = ? ORDER BY eventId ASC",
            [orderId]
        );
        return rows;
    },

    // The full, ordered event stream of all orders (used for replay)
    async getAllOrderEvents() {
        const [rows] = await db.query("SELECT * FROM OrderEvents ORDER BY eventId ASC");
        return rows;
    }
};
