const db = require("./dbRepository");

function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

// Warehouse rules. The warehouse owns the physical stock.
// Pick list status per order: Reserved -> Picking -> Packed  (or Released on cancel)
module.exports = {
    // ===== Product replica from the catalog =====
    async addProduct(product) {
        // New products get a default location until someone assigns a shelf
        await db.insertProduct({ ...product, location: "INBOUND" });
    },

    async updateProductInfo(product) {
        await db.updateProductInfo(product);
    },

    // FR3: check and reserve the stock of all order lines at once.
    // Returns { reserved: true } or { reserved: false, reason }.
    // Returns null if this order was already handled (idempotent).
    async reserveStock(orderId, lines) {
        const existing = await db.getPickList(orderId);
        if (existing.length > 0) {
            return null;
        }

        return db.withTransaction(async (connection) => {
            const productIds = lines.map((l) => Number(l.productId));
            const products = await db.getProductsForUpdate(connection, productIds);

            for (const line of lines) {
                const product = products.find((p) => p.productId === Number(line.productId));
                if (!product) {
                    return { reserved: false, reason: `Product ${line.productId} is not in the warehouse` };
                }
                if (product.amountStored < line.amount) {
                    return {
                        reserved: false,
                        reason: `Not enough stock for '${product.name}' (requested ${line.amount}, in stock ${product.amountStored})`
                    };
                }
            }

            for (const line of lines) {
                await db.addStock(connection, line.productId, -line.amount);
                await db.insertPickLine(connection, orderId, line.productId, line.amount);
            }
            return { reserved: true };
        });
    },

    // Payment done (or invoice sent): start picking. Returns the pick list or null.
    async startPicking(orderId) {
        const pickList = await db.getPickList(orderId);
        if (pickList.length === 0 || pickList[0].status !== "Reserved") {
            return null;
        }
        await db.withTransaction((connection) => db.setPickListStatus(connection, orderId, "Picking"));
        return pickList.map((l) => ({ ...l, status: "Picking" }));
    },

    // Warehouse employee finished picking: pack the order
    async packOrder(orderId) {
        const pickList = await db.getPickList(orderId);
        if (pickList.length === 0) {
            throw httpError(404, `No pick list for order ${orderId}`);
        }
        if (pickList[0].status !== "Picking") {
            throw httpError(409, `Order ${orderId} cannot be packed (pick list status: ${pickList[0].status})`);
        }

        const weight = Math.round(pickList.reduce((sum, l) => sum + Number(l.weight) * l.amount, 0) * 100) / 100;

        const packageId = await db.withTransaction(async (connection) => {
            const id = await db.insertPackage(connection, orderId, weight);
            await db.setPickListStatus(connection, orderId, "Packed");
            return id;
        });

        return { packageId, orderId: Number(orderId), weight };
    },

    // Order cancelled before it was packed: put the items back on the shelf
    async releaseStock(orderId) {
        const pickList = await db.getPickList(orderId);
        if (pickList.length === 0 || !["Reserved", "Picking"].includes(pickList[0].status)) {
            return false;
        }
        await db.withTransaction(async (connection) => {
            for (const line of pickList) {
                await db.addStock(connection, line.productId, line.amount);
            }
            await db.setPickListStatus(connection, orderId, "Released");
        });
        return true;
    },

    // Supplier delivered extra stock
    async restock(productId, amount) {
        if (!Number.isInteger(amount) || amount < 1) {
            throw httpError(400, "amount must be a whole number of at least 1");
        }
        const affected = await db.withTransaction((connection) => db.addStock(connection, productId, amount));
        if (affected === 0) {
            throw httpError(404, `Product ${productId} not found`);
        }
    },

    async getProducts() {
        return db.getProducts();
    },

    async getPickList(orderId) {
        return db.getPickList(orderId);
    },

    async getAllPickLists() {
        return db.getAllPickLists();
    }
};
