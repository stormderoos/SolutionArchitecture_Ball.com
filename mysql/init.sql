-- =====================================================================
-- Ball.com - database initialisation
--
-- One MySQL container hosts one database PER SERVICE (database-per-service on
-- schema level). A service only ever connects to its own database, with its own
-- user (see the bottom of this file). There are no foreign keys or queries
-- across databases: data that another context needs travels via events.
--
-- This script runs once, as root, when the MySQL volume is created. It owns the
-- schema, so the application users only need DML rights (least privilege).
-- After changing this file run:  docker compose down -v  &&  docker compose up --build
-- =====================================================================

CREATE DATABASE IF NOT EXISTS CatalogServiceDB;
CREATE DATABASE IF NOT EXISTS OrderServiceDB;
CREATE DATABASE IF NOT EXISTS OrderServiceReadDB;
CREATE DATABASE IF NOT EXISTS PaymentServiceDB;
CREATE DATABASE IF NOT EXISTS WarehouseServiceDB;
CREATE DATABASE IF NOT EXISTS ShippingServiceDB;
CREATE DATABASE IF NOT EXISTS CustomerServiceDB;


-- =====================================================================
-- CatalogServiceDB  (upstream owner of products and suppliers)
-- =====================================================================
USE CatalogServiceDB;

CREATE TABLE Supplier (
    supplierId INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    -- FR9: only verified suppliers may add products
    verified BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE Product (
    productId INT AUTO_INCREMENT PRIMARY KEY,
    supplierId INT NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    manufacturer VARCHAR(255),
    price DECIMAL(10,2) NOT NULL DEFAULT 0,
    weight DECIMAL(10,2) NOT NULL DEFAULT 0,
    -- Initial stock delivered by the supplier; the warehouse owns the stock after that
    initialStock INT NOT NULL DEFAULT 0,
    FOREIGN KEY (supplierId) REFERENCES Supplier(supplierId)
);

INSERT INTO Supplier (supplierId, name, verified) VALUES
    (1, 'Ball Supply Co.', TRUE),
    (2, 'Sporting Goods BV', TRUE),
    (3, 'Hydration Partners', TRUE);

INSERT INTO Product (productId, supplierId, name, description, manufacturer, price, weight, initialStock) VALUES
    (1, 1, 'Ball', 'Standard ball', 'Ball Co', 9.99, 0.25, 100),
    (2, 1, 'Football', 'Outdoor football', 'Ball Co', 12.99, 0.45, 50),
    (3, 3, 'Water bottle', 'Plastic water bottle', 'Hydration Partners', 4.75, 0.30, 200);


-- =====================================================================
-- OrderServiceDB  (write side of the order context: event store + snapshot)
-- =====================================================================
USE OrderServiceDB;

-- Replica of customers, kept up to date by customer_created/updated/deleted events
CREATE TABLE Customer (
    customerId INT PRIMARY KEY,
    name VARCHAR(255),
    address VARCHAR(255),
    phoneNumber VARCHAR(50),
    active BOOLEAN NOT NULL DEFAULT TRUE
);

-- Replica of catalog products, kept up to date by product_created/updated events
CREATE TABLE Product (
    productId INT PRIMARY KEY,
    name VARCHAR(255),
    description TEXT,
    price DECIMAL(10,2) NOT NULL DEFAULT 0
);

-- Snapshot of the current order state (a projection for fast validation).
-- The SOURCE OF TRUTH is the OrderEvents table below.
CREATE TABLE Orders (
    orderId INT AUTO_INCREMENT PRIMARY KEY,
    customerId INT NOT NULL,
    orderStatus VARCHAR(50) NOT NULL,
    paymentMethod VARCHAR(20) NOT NULL,
    totalAmount DECIMAL(10,2) NOT NULL,
    createdAt DATETIME NOT NULL,
    FOREIGN KEY (customerId) REFERENCES Customer(customerId)
);

-- Order lines: a snapshot of the product (price) at the moment of ordering
CREATE TABLE OrderProduct (
    orderId INT,
    productId INT,
    amount INT NOT NULL,
    unitPrice DECIMAL(10,2) NOT NULL,
    PRIMARY KEY (orderId, productId),
    FOREIGN KEY (orderId) REFERENCES Orders(orderId),
    FOREIGN KEY (productId) REFERENCES Product(productId)
);

-- Event sourcing: append-only event store (see the REVOKE at the bottom).
CREATE TABLE OrderEvents (
    eventId INT AUTO_INCREMENT PRIMARY KEY,
    orderId INT NOT NULL,
    eventType VARCHAR(50) NOT NULL,
    data JSON,
    createdAt DATETIME NOT NULL,
    INDEX idx_order_events_order (orderId)
);

INSERT INTO Product (productId, name, description, price) VALUES
    (1, 'Ball', 'Standard ball', 9.99),
    (2, 'Football', 'Outdoor football', 12.99),
    (3, 'Water bottle', 'Plastic water bottle', 4.75);


-- =====================================================================
-- OrderServiceReadDB  (read side of the order context, CQRS)
-- Filled ONLY by projecting order events. Never written by the write side.
-- =====================================================================
USE OrderServiceReadDB;

CREATE TABLE OrderView (
    orderId INT PRIMARY KEY,
    customerId INT,
    orderStatus VARCHAR(50),
    paymentMethod VARCHAR(20),
    totalAmount DECIMAL(10,2),
    itemCount INT,
    products JSON,
    createdAt DATETIME,
    updatedAt DATETIME
);


-- =====================================================================
-- PaymentServiceDB
-- =====================================================================
USE PaymentServiceDB;

CREATE TABLE Payment (
    paymentId INT AUTO_INCREMENT PRIMARY KEY,
    orderId INT NOT NULL,
    customerId INT,
    method VARCHAR(20) NOT NULL,      -- 'forward' (pay first) or 'after' (invoice)
    amount DECIMAL(10,2) NOT NULL,
    status VARCHAR(50) NOT NULL,      -- Pending, Paid, Invoiced, Refunded, Cancelled
    createdAt DATETIME NOT NULL,
    updatedAt DATETIME,
    -- Idempotency: one payment per order, even if an event is delivered twice
    UNIQUE KEY uq_payment_order (orderId)
);


-- =====================================================================
-- WarehouseServiceDB  (owns the physical stock)
-- =====================================================================
USE WarehouseServiceDB;

CREATE TABLE Product (
    productId INT PRIMARY KEY,
    name VARCHAR(255),
    weight DECIMAL(10,2) NOT NULL DEFAULT 0,
    location VARCHAR(50),
    amountStored INT NOT NULL DEFAULT 0
);

-- One row per order line. Status: Reserved -> Picking -> Packed (or Released)
CREATE TABLE PickList (
    orderId INT,
    productId INT,
    amount INT NOT NULL,
    status VARCHAR(20) NOT NULL,
    PRIMARY KEY (orderId, productId),
    FOREIGN KEY (productId) REFERENCES Product(productId)
);

CREATE TABLE Package (
    packageId INT AUTO_INCREMENT PRIMARY KEY,
    orderId INT NOT NULL UNIQUE,
    weight DECIMAL(10,2),
    createdAt DATETIME NOT NULL
);

INSERT INTO Product (productId, name, weight, location, amountStored) VALUES
    (1, 'Ball', 0.25, 'A-01', 100),
    (2, 'Football', 0.45, 'A-02', 50),
    (3, 'Water bottle', 0.30, 'B-01', 200);


-- =====================================================================
-- ShippingServiceDB
-- =====================================================================
USE ShippingServiceDB;

CREATE TABLE Carrier (
    carrierId INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    pricePerShipment DECIMAL(10,2) NOT NULL
);

-- Status: Awaiting package -> Shipped -> Delivered (or Cancelled)
CREATE TABLE Shipment (
    shipmentId INT AUTO_INCREMENT PRIMARY KEY,
    orderId INT NOT NULL UNIQUE,
    customerId INT,
    carrierId INT NULL,
    status VARCHAR(50) NOT NULL,
    trackingCode VARCHAR(100),
    packageWeight DECIMAL(10,2),
    shippingCost DECIMAL(10,2),
    createdAt DATETIME NOT NULL,
    shippedAt DATETIME NULL,
    deliveredAt DATETIME NULL,
    FOREIGN KEY (carrierId) REFERENCES Carrier(carrierId)
);

CREATE TABLE EventLogs (
    eventLogsId INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255),
    description TEXT,
    date DATETIME
);

-- FR5: at least 3 carriers to compare on price
INSERT INTO Carrier (name, pricePerShipment) VALUES
    ('PostNL', 5.95),
    ('DHL', 3.95),
    ('DPD', 4.95),
    ('UPS', 4.50);


-- =====================================================================
-- CustomerServiceDB  (customer data, support tickets, order tracking view)
-- =====================================================================
USE CustomerServiceDB;

CREATE TABLE Customer (
    customerId INT AUTO_INCREMENT PRIMARY KEY,
    companyName VARCHAR(255),
    firstName VARCHAR(255),
    lastName VARCHAR(255),
    phoneNumber VARCHAR(50),
    address VARCHAR(255),
    source VARCHAR(50) DEFAULT 'manual'
);

-- Read model for tracking and support (FR6, FR10), built from events
CREATE TABLE CustomerOrder (
    orderId INT PRIMARY KEY,
    customerId INT,
    orderStatus VARCHAR(50),
    totalAmount DECIMAL(10,2),
    carrier VARCHAR(255),
    trackingCode VARCHAR(100),
    updatedAt DATETIME,
    FOREIGN KEY (customerId) REFERENCES Customer(customerId)
);

-- FR7: messages sent to the customer (order confirmation, delivery)
CREATE TABLE Notification (
    notificationId INT AUTO_INCREMENT PRIMARY KEY,
    customerId INT,
    orderId INT,
    type VARCHAR(50),
    message TEXT,
    createdAt DATETIME
);

CREATE TABLE Ticket (
    ticketId INT AUTO_INCREMENT PRIMARY KEY,
    customerId INT,
    orderId INT NULL,
    subject VARCHAR(255),
    message TEXT,
    status VARCHAR(50) DEFAULT 'open',
    response TEXT NULL,
    createdAt DATETIME,
    updatedAt DATETIME,
    FOREIGN KEY (customerId) REFERENCES Customer(customerId)
);

CREATE TABLE EventLogs (
    eventLogsId INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255),
    description TEXT,
    date DATETIME
);


-- =====================================================================
-- Principle of least privilege
-- Every service connects with its own user that has ONLY DML rights
-- (SELECT/INSERT/UPDATE/DELETE) on its OWN database. No DDL, no root,
-- no access to other services' data.
-- mysql_native_password: the Node driver (mysql2) refuses MySQL 8's default
-- caching_sha2_password over a non-TLS connection inside the Docker network.
-- =====================================================================
CREATE USER IF NOT EXISTS 'catalog_app'@'%'   IDENTIFIED WITH mysql_native_password BY 'catalog_app_pw';
CREATE USER IF NOT EXISTS 'order_app'@'%'     IDENTIFIED WITH mysql_native_password BY 'order_app_pw';
CREATE USER IF NOT EXISTS 'orderread_app'@'%' IDENTIFIED WITH mysql_native_password BY 'orderread_app_pw';
CREATE USER IF NOT EXISTS 'payment_app'@'%'   IDENTIFIED WITH mysql_native_password BY 'payment_app_pw';
CREATE USER IF NOT EXISTS 'warehouse_app'@'%' IDENTIFIED WITH mysql_native_password BY 'warehouse_app_pw';
CREATE USER IF NOT EXISTS 'shipping_app'@'%'  IDENTIFIED WITH mysql_native_password BY 'shipping_app_pw';
CREATE USER IF NOT EXISTS 'customer_app'@'%'  IDENTIFIED WITH mysql_native_password BY 'customer_app_pw';

GRANT SELECT, INSERT, UPDATE, DELETE ON CatalogServiceDB.*   TO 'catalog_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON OrderServiceReadDB.* TO 'orderread_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON PaymentServiceDB.*   TO 'payment_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON WarehouseServiceDB.* TO 'warehouse_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON ShippingServiceDB.*  TO 'shipping_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON CustomerServiceDB.*  TO 'customer_app'@'%';

-- Order service: the event store OrderEvents is append-only, so the order user
-- may only SELECT/INSERT there. History can never be changed or removed.
GRANT SELECT, INSERT ON OrderServiceDB.OrderEvents                    TO 'order_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON OrderServiceDB.Orders         TO 'order_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON OrderServiceDB.OrderProduct   TO 'order_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON OrderServiceDB.Customer       TO 'order_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON OrderServiceDB.Product        TO 'order_app'@'%';

FLUSH PRIVILEGES;
