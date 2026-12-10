# Ball.com – Solution Architecture

Microservices-uitwerking van de Ball.com-casus (Avans, Solution Architecture).
Node.js-services communiceren via RabbitMQ (publish/subscribe op domain events),
elke service heeft een eigen MySQL-database, de order-context gebruikt CQRS en
event sourcing, en klanten worden geïmporteerd uit een extern systeem.

## Starten

Vereist: Docker Desktop.

```powershell
docker compose up --build
```

Na een wijziging in `mysql/init.sql`, of om met een schone lei te beginnen:

```powershell
docker compose down -v
docker compose up --build
```

Ongeveer 15 seconden na het opstarten importeert de customer service de klanten
uit het externe systeem. Pas daarna kun je bestellingen plaatsen.

Postman: importeer `postman/Ball.com.postman_collection.json` en draai de map
**Demo-scenario** (Run folder) voor de volledige keten.

## Services

| Service | Poort | Rol |
|---|---|---|
| catalog | 5002 | Producten en leveranciers (upstream bron). Leveranciers moeten geverifieerd zijn. |
| order | 5000 | Schrijfkant van orders (commands), event store, statusverloop |
| orderread | 5010 | Leeskant van orders (queries), projectie uit events (CQRS) |
| payment | 5001 | Vooraf betalen of achteraf (factuur) |
| warehouse | 5100 | Voorraad reserveren, picklijsten, verpakken |
| shipping | 5004 | Goedkoopste vervoerder kiezen, verzenden, leveren |
| customer | 5003 | Klanten, tickets, order-tracking, notificaties, import externe klanten |
| external-customer-system | 8080 | Het bestaande externe systeem met de nachtelijke CSV-export |
| rabbitmq | 15672 | Management-UI (guest / guest) |
| mysql | 3307 | Eén container, één database per service |

Elke service heeft `GET /health`.

## Orderverloop (choreografie via events)

```
POST /order ─► order_created
   warehouse: reserveert voorraad ─► stock_reserved | stock_reservation_failed (order wordt Cancelled)
   payment:   vooraf ─► payment_completed  |  achteraf ─► payment_deferred
   warehouse: start picken ─► picking_started
POST /package (magazijnmedewerker) ─► order_packed
   shipping:  vergelijkt vervoerders, kiest goedkoopste ─► shipment_dispatched
PUT /shipment/:id/deliver (vervoerder) ─► shipment_delivered
```

De order service vertaalt elk van deze events naar een orderstatus:
`Order created → Stock reserved → Paid/Invoiced → Picking products → Packed → Shipped → Delivered`
(of `Cancelled`, kan tot het moment van verzenden). Elke statuswijziging wordt als
`order_status_updated` gepubliceerd voor de leesmodellen (orderread, customer).

## Eventcontract

| Event | Publisher | Subscribers |
|---|---|---|
| product_created / product_updated | catalog | order, warehouse |
| supplier_registered / supplier_verified | catalog | (nog niemand) |
| customer_created / customer_updated / customer_deleted | customer | order |
| order_created | order | orderread, payment, warehouse, shipping, customer |
| order_status_updated | order | orderread, customer |
| order_cancelled | order | payment, warehouse, shipping |
| stock_reserved / stock_reservation_failed | warehouse | order (+ payment voor stock_reserved) |
| picking_started / order_packed | warehouse | order (+ shipping voor order_packed) |
| stock_released | warehouse | (nog niemand) |
| payment_completed / payment_deferred | payment | order, warehouse |
| payment_refunded | payment | (nog niemand) |
| shipment_dispatched | shipping | order, customer |
| shipment_delivered | shipping | order |

Een bericht dat een service niet kan verwerken komt in de queue `dead_letters` (Dead Letter Channel).
Ongeldige regels uit de klantimport komen in `customer_import_invalid` (Invalid Message Channel).

## Projectstructuur per service

- `server.js` – HTTP-endpoints en welke events de service publiceert/consumeert
- `dbService.js` – domeinregels
- `dbRepository.js` – SQL
- `messageBus.js` – RabbitMQ (identiek in elke service)
- `db.js` – connection pool (eigen DB-user met alleen DML-rechten)

## Licentie

MIT
