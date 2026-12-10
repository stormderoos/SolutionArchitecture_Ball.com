// messageBus.js
// Shared RabbitMQ helper. Every service has an identical copy of this file
// (each service is built from its own Docker context, so it cannot import a
// shared folder).
//
// Pattern: publish/subscribe over one DIRECT exchange.
//   - A publisher publishes an EVENT with routing key = the event name
//     (e.g. "order_created"). It does not know who listens.
//   - A subscriber owns ONE queue and binds it to the event names it cares
//     about. It does not know who publishes.
// Publisher and subscriber only share the event contract (name + payload).
//
// Dead Letter Channel: if a handler throws, the message is rejected and RabbitMQ
// moves it to the "dead_letters" queue instead of losing it or retrying forever.
// You can inspect those messages in the RabbitMQ management UI.
const amqp = require("amqplib");
const crypto = require("crypto");

const RABBITMQ_URL = process.env.RABBITMQ_URL || "amqp://localhost";
const EXCHANGE = "local_exchange";
const DEAD_LETTER_EXCHANGE = "dead_letter_exchange";
const DEAD_LETTER_QUEUE = "dead_letters";

let channel = null;

// Connect to RabbitMQ, retrying until the broker is available
async function connectWithRetry(serviceName) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await amqp.connect(RABBITMQ_URL);
        } catch (err) {
            console.log(`[${serviceName}] RabbitMQ not ready (attempt ${attempt}), retrying in 3s...`);
            await new Promise((resolve) => setTimeout(resolve, 3000));
        }
    }
}

// Connect, declare the topology and start consuming.
// - queueName: the queue owned by this service (null if it only publishes)
// - events:    the event names this service subscribes to
// - handler:   async (event, data, meta) => {...}
async function connect(serviceName, queueName, events, handler) {
    const connection = await connectWithRetry(serviceName);

    // If the broker goes away, stop the process so Docker restarts it cleanly
    connection.on("close", () => {
        console.error(`[${serviceName}] RabbitMQ connection closed, exiting so Docker can restart the service`);
        process.exit(1);
    });

    channel = await connection.createChannel();

    // Handle one message at a time per service instance (fair dispatch)
    await channel.prefetch(1);

    // Event exchange (pub/sub) and dead letter channel
    await channel.assertExchange(EXCHANGE, "direct", { durable: true });
    await channel.assertExchange(DEAD_LETTER_EXCHANGE, "fanout", { durable: true });
    await channel.assertQueue(DEAD_LETTER_QUEUE, { durable: true });
    await channel.bindQueue(DEAD_LETTER_QUEUE, DEAD_LETTER_EXCHANGE, "");

    console.log(`[${serviceName}] Connected to RabbitMQ`);

    if (!queueName || events.length === 0) {
        return;
    }

    // The service's own durable queue; failed messages go to the dead letter exchange
    await channel.assertQueue(queueName, { durable: true, deadLetterExchange: DEAD_LETTER_EXCHANGE });

    // Subscribe: bind the queue to every event name this service is interested in
    for (const event of events) {
        await channel.bindQueue(queueName, EXCHANGE, event);
        console.log(`[${serviceName}] Subscribed to '${event}'`);
    }

    await channel.consume(queueName, async (message) => {
        if (!message) {
            return;
        }

        let json = null;
        try {
            json = JSON.parse(message.content.toString());
            console.log(`[${serviceName}] <- ${json.meta.event} ${JSON.stringify(json.data)}`);

            await handler(json.meta.event, json.data, json.meta);

            channel.ack(message);
        } catch (err) {
            // Do not lose the message and do not retry forever: dead-letter it
            const name = json ? json.meta.event : "unparseable message";
            console.error(`[${serviceName}] Handling '${name}' failed, moved to '${DEAD_LETTER_QUEUE}': ${err.message}`);
            channel.nack(message, false, false);
        }
    });
}

// Publish an event. The routing key is the event name (pub/sub, no receiver named).
function publish(event, data) {
    if (!channel) {
        throw new Error("Message bus is not connected");
    }

    const message = {
        meta: {
            uuid: crypto.randomUUID(),
            event: event,
            occurredAt: new Date().toISOString()
        },
        data: data
    };

    channel.publish(EXCHANGE, event, Buffer.from(JSON.stringify(message)), {
        persistent: true,
        contentType: "application/json"
    });

    console.log(`[bus] -> ${event} ${JSON.stringify(data)}`);
}

// Point-to-point: put a message on a specific queue owned by THIS service
// (used for the Invalid Message Channel of the customer import, not for events).
async function sendToQueue(queueName, data) {
    if (!channel) {
        throw new Error("Message bus is not connected");
    }
    await channel.assertQueue(queueName, { durable: true });
    channel.sendToQueue(queueName, Buffer.from(JSON.stringify(data)), {
        persistent: true,
        contentType: "application/json"
    });
}

function isConnected() {
    return channel !== null;
}

module.exports = { connect, publish, sendToQueue, isConnected };
