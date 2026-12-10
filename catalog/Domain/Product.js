// Product in the catalog context: an article offered for sale in the webshop.
class Product {
    // Fields a supplier may send when adding a product
    static get allowedFields() {
        return ["supplierId", "name", "description", "manufacturer", "price", "weight", "initialStock"];
    }

    // Fields that may be changed afterwards (stock is owned by the warehouse)
    static get updatableFields() {
        return ["name", "description", "manufacturer", "price", "weight"];
    }

    constructor({ productId, supplierId, name, description, manufacturer, price, weight, initialStock }) {
        this.productId = productId ?? null;
        this.supplierId = supplierId != null ? Number(supplierId) : null;
        this.name = name;
        this.description = description ?? null;
        this.manufacturer = manufacturer ?? null;
        this.price = Number(price) || 0;
        this.weight = Number(weight) || 0;
        this.initialStock = Number(initialStock) || 0;
    }

    static fromPayload(payload) {
        return new Product(payload || {});
    }
}

module.exports = Product;
