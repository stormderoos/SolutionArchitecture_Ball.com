const db = require("./dbRepository");
const Product = require("./Domain/Product");
const Supplier = require("./Domain/Supplier");

function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

// Reject fields that are not part of the contract
function validateAllowedFields(payload, allowedFields, entityName) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw httpError(400, `${entityName} data must be an object`);
    }
    const invalidFields = Object.keys(payload).filter((field) => !allowedFields.includes(field));
    if (invalidFields.length > 0) {
        throw httpError(400, `Unexpected field(s) in ${entityName} data: ${invalidFields.join(", ")}`);
    }
}

module.exports = {
    // ===== Products =====
    async getAllProducts() {
        return db.getAllProducts();
    },

    async getProduct(productId) {
        const product = await db.getProduct(productId);
        if (!product) {
            throw httpError(404, `Product ${productId} does not exist`);
        }
        return product;
    },

    // FR8 + FR9: a supplier adds a product; only verified suppliers may do so
    async createProduct(payload) {
        validateAllowedFields(payload, Product.allowedFields, "product");
        const product = Product.fromPayload(payload);

        if (!product.name) {
            throw httpError(400, "Product name is required");
        }
        if (product.price <= 0) {
            throw httpError(400, "Product price must be greater than 0");
        }
        if (!product.supplierId) {
            throw httpError(400, "supplierId is required");
        }

        const supplier = await db.getSupplier(product.supplierId);
        if (!supplier) {
            throw httpError(400, `Supplier ${product.supplierId} does not exist`);
        }
        if (!supplier.verified) {
            throw httpError(403, `Supplier ${supplier.name} is not verified yet and may not add products`);
        }

        return db.createProduct(product);
    },

    async updateProduct(productId, payload) {
        validateAllowedFields(payload, Product.updatableFields, "product");
        const existing = await this.getProduct(productId);
        const updated = Product.fromPayload({ ...existing, ...payload });
        return db.updateProduct(productId, updated);
    },

    // ===== Suppliers =====
    async getAllSuppliersWithProducts() {
        const suppliers = await db.getAllSuppliers();
        for (const supplier of suppliers) {
            supplier.products = await db.getProductsBySupplier(supplier.supplierId);
        }
        return suppliers;
    },

    async createSupplier(payload) {
        validateAllowedFields(payload, Supplier.allowedFields, "supplier");
        const supplier = Supplier.fromPayload(payload);
        if (!supplier.name) {
            throw httpError(400, "Supplier name is required");
        }
        return db.createSupplier(supplier);
    },

    async updateSupplier(supplierId, payload) {
        validateAllowedFields(payload, Supplier.allowedFields, "supplier");
        if (!(await db.getSupplier(supplierId))) {
            throw httpError(404, `Supplier ${supplierId} does not exist`);
        }
        return db.updateSupplier(supplierId, Supplier.fromPayload(payload));
    },

    // FR9: Ball.com verifies a new supplier (verification process)
    async verifySupplier(supplierId) {
        const supplier = await db.getSupplier(supplierId);
        if (!supplier) {
            throw httpError(404, `Supplier ${supplierId} does not exist`);
        }
        if (supplier.verified) {
            return { supplier, changed: false };
        }
        return { supplier: await db.verifySupplier(supplierId), changed: true };
    }
};
