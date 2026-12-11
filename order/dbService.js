const db = require("./dbRepository");

// ===== Order aggregate rules =====

// Case: an order contains one to twenty different items
const MIN_ITEMS = 1;
const MAX_ITEMS = 20;
const PAYMENT_METHODS = ["forward", "after"];

// Lifecycle of an order. The number is the progression rank: the status may only
// move forward. "Paid" (forward-pay) and "Invoiced" (after-pay) are alternatives
// on the same step. "Cancelled" is a final status, allowed until the order ships.
const STATUS_RANK = {
    "Order created": 0,
    "Stock reserved": 1,
    "Paid": 2,
    "Invoiced": 2,
    "Picking products": 3,
    "Packed": 4,
    "Shipped": 5,
    "Delivered": 6
};
const CANCELLED = "Cancelled";

// Which incoming domain event moves the order to which status. Other services
// only announce what happened in THEIR context; the order service itself decides
// what that means for the order (the status is not sent by other services).
const EVENT_TO_STATUS = {
    stock_reserved: "Stock reserved",
    stock_reservation_failed: CANCELLED,
    payment_completed: "Paid",
    payment_deferred: "Invoiced",
    picking_started: "Picking products",
    order_packed: "Packed",
    shipment_dispatched: "Shipped",
    shipment_delivered: "Delivered"
};

function validationError(message) {
    const error = new Error(message);
    error.status = 400;
    return error;
}

// Event sourcing: rebuild the state of an order PURELY from its events.
// The Orders table is only a snapshot; you could delete it and rebuild it from here.
function replayEvents(events) {
    let state = null;

    for (const ev of events) {
        const data = typeof ev.data === "string" ? JSON.parse(ev.data) : (ev.data || {});

        if (ev.eventType === "OrderCreated") {
            state = {
                orderId: ev.orderId,
                customerId: data.customerId,
                paymentMethod: data.paymentMethod,
                totalAmount: data.totalAmount,
                products: data.products,
                orderStatus: data.orderStatus,
                createdAt: data.createdAt
            };
        } else if (ev.eventType === "OrderStatusChanged" && state) {
            state.orderStatus = data.orderStatus;
        }
    }

    return state;
}

// Is moving from the current status to the new status allowed?
function isAllowedTransition(currentStatus, newStatus) {
    if (currentStatus === CANCELLED) {
        return false;
    }
    if (newStatus === CANCELLED) {
        return STATUS_RANK[currentStatus] < STATUS_RANK["Shipped"];
    }
    return STATUS_RANK[newStatus] > STATUS_RANK[currentStatus];
}

module.exports = {
    EVENT_TO_STATUS,
    CANCELLED,

    // ===== Commands =====

    // Place an order: validate, take a price snapshot and store the first event
    async placeOrder(request) {
        const customerId = Number(request.customerId);
        const paymentMethod = request.paymentMethod || "forward";
        const requestedLines = Array.isArray(request.products) ? request.products : [];

        // Validation (FR2): customer, payment method, 1..20 different products
        const customer = await db.getCustomer(customerId);
        if (!customer || !customer.active) {
            throw validationError(`Customer ${request.customerId} is unknown`);
        }
        if (!PAYMENT_METHODS.includes(paymentMethod)) {
            throw validationError(`paymentMethod must be one of: ${PAYMENT_METHODS.join(", ")}`);
        }
        if (requestedLines.length < MIN_ITEMS || requestedLines.length > MAX_ITEMS) {
            throw validationError(`An order must contain ${MIN_ITEMS} to ${MAX_ITEMS} different products`);
        }

        const productIds = requestedLines.map((line) => Number(line.productId));
        if (new Set(productIds).size !== productIds.length) {
            throw validationError("Each product may only appear once in an order (use 'amount')");
        }
        for (const line of requestedLines) {
            if (!Number.isInteger(Number(line.amount)) || Number(line.amount) < 1) {
                throw validationError(`Amount for product ${line.productId} must be a whole number of at least 1`);
            }
        }

        const products = await db.getProductsByIds(productIds);
        if (products.length !== productIds.length) {
            const known = products.map((p) => p.productId);
            const unknown = productIds.filter((id) => !known.includes(id));
            throw validationError(`Unknown product(s): ${unknown.join(", ")}`);
        }

        // Snapshot of the price at the moment of ordering (ubiquitous language:
        // in the order context a product is a snapshot, independent of later price changes)
        const lines = requestedLines.map((line) => {
            const product = products.find((p) => p.productId === Number(line.productId));
            return {
                productId: product.productId,
                name: product.name,
                amount: Number(line.amount),
                unitPrice: Number(product.price)
            };
        });
        const totalAmount = Math.round(lines.reduce((sum, l) => sum + l.amount * l.unitPrice, 0) * 100) / 100;

        const order = {
            customerId,
            paymentMethod,
            totalAmount,
            products: lines,
            orderStatus: "Order created",
            createdAt: new Date()
        };

        // Snapshot + event in ONE transaction
        order.orderId = await db.withTransaction(async (connection) => {
            const orderId = await db.insertOrder(connection, order);
            for (const line of lines) {
                await db.insertOrderLine(connection, orderId, line);
            }
            await db.appendOrderEvent(connection, orderId, "OrderCreated", order);
            return orderId;
        });

        return order;
    },

    // Change the status of an order. The current status is determined by
    // REPLAYING the event store, not by reading the snapshot.
    async changeStatus(orderId, newStatus, reason) {
        const current = replayEvents(await db.getOrderEvents(orderId));

        if (!current) {
            throw validationError(`Order ${orderId} does not exist`);
        }
        if (!isAllowedTransition(current.orderStatus, newStatus)) {
            console.log(`[OrderService] Ignoring '${newStatus}' for order ${orderId} (current: '${current.orderStatus}')`);
            return { applied: false, order: current };
        }

        await db.withTransaction(async (connection) => {
            await db.appendOrderEvent(connection, orderId, "OrderStatusChanged", {
                orderStatus: newStatus,
                previousStatus: current.orderStatus,
                reason: reason || null
            });
            await db.updateOrderStatus(connection, orderId, newStatus);
        });

        return {
            applied: true,
            previousStatus: current.orderStatus,
            order: { ...current, orderStatus: newStatus }
        };
    },

    // ===== Replicas of other contexts =====
    async upsertCustomer(customer) {
        return db.upsertCustomer(customer);
    },

    async deactivateCustomer(customerId) {
        return db.deactivateCustomer(customerId);
    },

    async upsertProduct(product) {
        return db.upsertProduct(product);
    },

    // ===== Event store queries =====
    async getOrderHistory(orderId) {
        const events = await db.getOrderEvents(orderId);
        return {
            orderId: Number(orderId),
            eventCount: events.length,
            reconstructedState: replayEvents(events),
            events
        };
    },

    async getAllOrderEvents() {
        return db.getAllOrderEvents();
    }
};
