// Supplier in the catalog context: a third party that may add products.
// A new supplier starts unverified (FR9) and must be verified first.
class Supplier {
    static get allowedFields() {
        return ["name"];
    }

    constructor({ supplierId, name, verified = false }) {
        this.supplierId = supplierId ?? null;
        this.name = name;
        this.verified = Boolean(verified);
    }

    static fromPayload(payload) {
        return new Supplier(payload || {});
    }
}

module.exports = Supplier;
