const db = require("./db");

module.exports = {
    // Run statements in one transaction (stock changes must be all-or-nothing)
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

    // ===== Products / stock =====
    async getProducts() {
        const [rows] = await db.query("SELECT * FROM Product ORDER BY productId");
        return rows;
    },

    // New product from the catalog: the initial stock comes with it
    async insertProduct(product) {
        await db.query(
            "INSERT IGNORE INTO Product (productId, name, weight, location, amountStored) VALUES (?, ?, ?, ?, ?)",
            [product.productId, product.name, product.weight ?? 0, product.location, product.initialStock ?? 0]
        );
    },

    // Catalog changed a product: only sync descriptive data, the stock is ours
    async updateProductInfo(product) {
        await db.query(
            "UPDATE Product SET name = ?, weight = ? WHERE productId = ?",
            [product.name, product.weight ?? 0, product.productId]
        );
    },

    async addStock(connection, productId, amount) {
        const [result] = await connection.query(
            "UPDATE Product SET amountStored = amountStored + ? WHERE productId = ?",
            [amount, productId]
        );
        return result.affectedRows;
    },

    // Lock the rows so two orders can't reserve the same last item
    async getProductsForUpdate(connection, productIds) {
        const [rows] = await connection.query(
            "SELECT * FROM Product WHERE productId IN (?) FOR UPDATE",
            [productIds]
        );
        return rows;
    },

    // ===== Pick lists =====
    async insertPickLine(connection, orderId, productId, amount) {
        await connection.query(
            "INSERT INTO PickList (orderId, productId, amount, status) VALUES (?, ?, ?, 'Reserved')",
            [orderId, productId, amount]
        );
    },

    async getPickList(orderId) {
        const [rows] = await db.query(
            "SELECT pl.orderId, pl.productId, p.name, p.location, p.weight, pl.amount, pl.status " +
            "FROM PickList pl JOIN Product p ON p.productId = pl.productId WHERE pl.orderId = ?",
            [orderId]
        );
        return rows;
    },

    async getAllPickLists() {
        const [rows] = await db.query(
            "SELECT pl.orderId, pl.productId, p.name, p.location, pl.amount, pl.status " +
            "FROM PickList pl JOIN Product p ON p.productId = pl.productId ORDER BY pl.orderId DESC"
        );
        return rows;
    },

    async setPickListStatus(connection, orderId, status) {
        await connection.query("UPDATE PickList SET status = ? WHERE orderId = ?", [status, orderId]);
    },

    // ===== Packages =====
    async insertPackage(connection, orderId, weight) {
        const [result] = await connection.query(
            "INSERT INTO Package (orderId, weight, createdAt) VALUES (?, ?, ?)",
            [orderId, weight, new Date()]
        );
        return result.insertId;
    }
};
