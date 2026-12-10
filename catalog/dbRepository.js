const db = require("./db");

// Plain SQL for the catalog. The schema is created by mysql/init.sql (least
// privilege: this service only has SELECT/INSERT/UPDATE/DELETE rights).
function toProduct(row) {
    return {
        productId: row.productId,
        supplierId: row.supplierId,
        name: row.name,
        description: row.description,
        manufacturer: row.manufacturer,
        price: Number(row.price),
        weight: Number(row.weight),
        initialStock: row.initialStock
    };
}

function toSupplier(row) {
    return { supplierId: row.supplierId, name: row.name, verified: Boolean(row.verified) };
}

module.exports = {
    // ===== Products =====
    async getAllProducts() {
        const [rows] = await db.query("SELECT * FROM Product ORDER BY productId");
        return rows.map(toProduct);
    },

    async getProduct(productId) {
        const [rows] = await db.query("SELECT * FROM Product WHERE productId = ?", [productId]);
        return rows[0] ? toProduct(rows[0]) : null;
    },

    async createProduct(product) {
        const [result] = await db.query(
            "INSERT INTO Product (supplierId, name, description, manufacturer, price, weight, initialStock) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [product.supplierId, product.name, product.description, product.manufacturer, product.price, product.weight, product.initialStock]
        );
        return this.getProduct(result.insertId);
    },

    async updateProduct(productId, product) {
        await db.query(
            "UPDATE Product SET name = ?, description = ?, manufacturer = ?, price = ?, weight = ? WHERE productId = ?",
            [product.name, product.description, product.manufacturer, product.price, product.weight, productId]
        );
        return this.getProduct(productId);
    },

    // ===== Suppliers =====
    async getAllSuppliers() {
        const [rows] = await db.query("SELECT * FROM Supplier ORDER BY supplierId");
        return rows.map(toSupplier);
    },

    async getSupplier(supplierId) {
        const [rows] = await db.query("SELECT * FROM Supplier WHERE supplierId = ?", [supplierId]);
        return rows[0] ? toSupplier(rows[0]) : null;
    },

    async getProductsBySupplier(supplierId) {
        const [rows] = await db.query("SELECT * FROM Product WHERE supplierId = ? ORDER BY productId", [supplierId]);
        return rows.map(toProduct);
    },

    async createSupplier(supplier) {
        const [result] = await db.query("INSERT INTO Supplier (name, verified) VALUES (?, FALSE)", [supplier.name]);
        return this.getSupplier(result.insertId);
    },

    async updateSupplier(supplierId, supplier) {
        await db.query("UPDATE Supplier SET name = ? WHERE supplierId = ?", [supplier.name, supplierId]);
        return this.getSupplier(supplierId);
    },

    async verifySupplier(supplierId) {
        await db.query("UPDATE Supplier SET verified = TRUE WHERE supplierId = ?", [supplierId]);
        return this.getSupplier(supplierId);
    }
};
