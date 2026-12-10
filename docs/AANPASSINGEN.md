# Aanpassingen na feedback – branch `verbeteringen-na-feedback`

Dit document legt uit wat er in de code is veranderd ten opzichte van `main`, en waarom.
Het is geordend naar de feedback van de beoordelaar en de eisen uit de opdracht.
Onderaan staat wat er in het **verslag en de ArchiMate-diagrammen** moet worden aangepast,
zodat het document en de code weer met elkaar overeenkomen.

---

## 1. Samenvatting

| Probleem (feedback / opdracht) | Oplossing |
|---|---|
| "De microservices hebben nog te veel kennis van elkaar" | Eén gedeelde `messageBus.js`. Services publiceren domain events en binden alleen aan de events die ze nodig hebben. Geen HTTP-calls meer tussen services. De order service bepaalt zelf de orderstatus uit events in plaats van dat andere services statussen "voorschrijven". |
| Tabellen werden "on the fly" aangemaakt | Alle schema's staan in `mysql/init.sql`. Elke service heeft een eigen DB-user met alleen `SELECT/INSERT/UPDATE/DELETE` op de eigen database. Geen `CREATE TABLE` meer in code. |
| "Ik kom er op basis van de code niet uit" (CQRS) | Duidelijke scheiding: `order` = alleen commands (schrijven), `orderRead` = alleen queries, gevuld door projecties van events. Geen lees-endpoints meer op de schrijfkant (behalve de event-historie). |
| Event sourcing was alleen logging | `OrderEvents` is een append-only event store (DB-user mag er alleen in `INSERT`en en `SELECT`en). De actuele status wordt bij elke wijziging opnieuw berekend door de events af te spelen (`replayEvents`). `POST /order/replay` herbouwt de leesmodellen. |
| Integratie met extern klantsysteem volgde de opdracht niet | Eigen container `external-customer-system` levert de nachtelijke CSV via HTTP. De import gebruikt EIP: File Transfer/Channel Adapter, Message Translator, Invalid Message Channel, Idempotent Receiver, Event Message. Draait 's nachts, bij opstarten en op verzoek. |
| Procesvolgorde klopte niet met de casus | Choreografie: bestellen → voorraad reserveren → betalen (vooraf) of factureren (achteraf) → picken → verpakken → goedkoopste vervoerder → leveren. |
| Ontbrekende functionaliteit (FR's) | FR2 (1–20 producten), FR3 (voorraadcontrole, anders Cancelled), FR5 (≥3 vervoerders vergelijken), FR7 (notificaties), FR9 (alleen geverifieerde leveranciers), status Delivered, health checks (NFR8). |
| Bugs en dode code | Zie §9. |

---

## 2. Messaging: één gedeelde berichtenmodule

**Bestand:** `*/messageBus.js` (in elke service identiek; Docker-builds kunnen geen bestanden buiten de servicemap gebruiken).

- Eén `direct` exchange `local_exchange`. De **routing key is de eventnaam** (bijv. `order_created`).
- Elke service heeft één eigen, durable queue (`order_service`, `payment_service`, …) die alleen
  gebonden wordt aan de events die die service nodig heeft → **publish/subscribe**: de publisher weet niet wie luistert.
- Envelope: `{ meta: { uuid, event, occurredAt }, data }`, persistent verstuurd.
- `prefetch(1)` + handmatige `ack`. Als een handler een fout gooit: `nack` → **Dead Letter Channel**
  (`dead_letter_exchange` → queue `dead_letters`). Zo raakt er geen bericht kwijt en blijft de queue niet hangen.
- Retry bij het verbinden met RabbitMQ; als de verbinding wegvalt stopt de service en herstart Docker hem (`restart: unless-stopped`).

**Waarom:** voorheen had elke service zijn eigen variant (dubbel publiceren in catalog, niet-persistente berichten,
eigen routing keys per service). Dat zorgde voor koppeling: een service moest weten naar welke queue hij moest sturen.

## 3. Database en least privilege

**Bestand:** `mysql/init.sql` (volledig herschreven).

- Eén database per service (database-per-service), plus `OrderServiceReadDB` voor de leeskant.
- Per service een user `<service>_app` met alleen DML-rechten op de eigen database.
- `order_app` mag op `OrderEvents` alleen `SELECT, INSERT` → de event store is technisch afgedwongen append-only.
- De order service heeft een **replica** van klanten en producten (`Customer`, `Product`) die alleen via events wordt gevuld.
  Zo kan hij een bestelling valideren zonder een andere service aan te roepen. De oude 1000 geseede klanten zijn weg.
- De DB-users gebruiken `mysql_native_password`: de actuele `mysql2`-driver weigert de MySQL 8-standaard
  (`caching_sha2_password`) over een verbinding zonder TLS, waardoor geen enkele service kon inloggen.
- Seed: 3 geverifieerde leveranciers, 3 producten (met magazijnlocaties) en 4 vervoerders.
- Verwijderd: `mysql/init2_customer_shipping.sql` (dubbel), `err.tmp`, `orderRead/excelReader.js`.

> Na het wisselen naar deze branch **altijd** `docker compose down -v` draaien: `init.sql` wordt alleen uitgevoerd op een lege volume.

## 4. Order (schrijfkant) – CQRS + event sourcing

**Bestanden:** `order/server.js`, `order/dbService.js`, `order/dbRepository.js`.

- `POST /order` `{ customerId, paymentMethod: "forward"|"after", products: [{ productId, amount }] }`
  - Validatie: klant bestaat en is actief, 1–20 orderregels (FR2), geen dubbele producten, aantallen ≥ 1, producten bestaan.
  - De **prijs wordt vastgelegd op het moment van bestellen** (`unitPrice`), zodat een latere prijswijziging de order niet verandert.
  - In **één transactie**: order + regels opslaan én `OrderCreated` in de event store. Daarna `order_created` publiceren.
- `POST /order/:id/cancel` – kan tot de order verzonden is; daarna 409.
- `GET /order/:id/history` – alle events + de toestand die daaruit opnieuw is berekend.
- `POST /order/replay` – speelt de event store opnieuw af op de bus (gemarkeerd `replay: true`).
- `PUT /order` en `DELETE /order` zijn **verwijderd**: een geplaatste order is een feit; je annuleert hem in plaats van hem te wijzigen of te verwijderen.
- **Statusverloop** wordt door de order service zelf afgeleid uit events van andere contexten (`EVENT_TO_STATUS`):

  | Event | Status |
  |---|---|
  | `stock_reserved` | Stock reserved |
  | `stock_reservation_failed` | Cancelled |
  | `payment_completed` / `payment_deferred` | Paid / Invoiced |
  | `picking_started` | Picking products |
  | `order_packed` | Packed |
  | `shipment_dispatched` | Shipped |
  | `shipment_delivered` | Delivered |

  Alleen overgangen "vooruit" worden toegepast (een te laat of dubbel bericht wordt genegeerd → **idempotent**).
  Elke toegepaste wijziging wordt als `OrderStatusChanged` in de event store gezet en als `order_status_updated` gepubliceerd.

**Waarom:** voorheen publiceerden payment/warehouse/shipping zelf "de nieuwe orderstatus", waardoor zij kennis hadden van
het order-domein. Nu melden zij alleen wat er in hún domein gebeurde.

## 5. OrderRead (leeskant)

**Bestanden:** `orderRead/*`.

- Abonneert op `order_created` en `order_status_updated` en projecteert die naar `OrderView` (incl. producten als JSON en aantal items).
- `GET /order`, `GET /order?customerId=…`, `GET /order/:id` (404 zolang de projectie er nog niet is → **eventual consistency**, zichtbaar in Postman).
- Verwijderd: eigen "event store", `/event`, `/customerData`, runtime `CREATE TABLE`, en het lokaal inlezen van de CSV.

## 6. Payment, Warehouse, Shipping

**Payment** – bij `order_created` een betaling `Pending`. Bij `stock_reserved`: vooraf → `Paid` (`payment_completed`),
achteraf → `Invoiced` (`payment_deferred`). `POST /payment/:orderId/pay` om een factuur te betalen.
Bij `order_cancelled`: `Paid` → `Refunded`, anders `Cancelled`. Volgorde: eerst voorraad, dan geld (geen geld innen voor iets dat niet leverbaar is).

**Warehouse** – eigenaar van de voorraad. Bij `order_created` wordt in één transactie (met `SELECT … FOR UPDATE`) voorraad
gereserveerd en een picklijst met locaties gemaakt (FR3, FR4), of `stock_reservation_failed`. Na betaling (of factuur) start
het picken (`picking_started`). `POST /package` (magazijnmedewerker) → `order_packed` met gewicht. Bij annuleren wordt voorraad vrijgegeven.
Nieuwe producten komen binnen via `product_created`. De HTTP-synchronisatie met catalog bij opstarten is weg.

**Shipping** – bij `order_created` een zending `Awaiting package`. Bij `order_packed` worden **alle vervoerders (minimaal 3)
vergeleken en de goedkoopste gekozen** (FR5); de vergelijking komt in het auditlog. Publiceert `shipment_dispatched` met
trackingcode. `PUT /shipment/:id/deliver` (vervoerder meldt levering) → `shipment_delivered`.
Voorheen werd de status van de order door shipping te vroeg op "Shipment pending" gezet, waardoor "Paid" werd genegeerd.

## 7. Catalog

**Bestanden:** `catalog/*`.

- Gewone async MySQL-repository. De oude versie probeerde `CREATE DATABASE/TABLE` te doen; dat mislukte (geen rechten) en viel
  dan stil terug op een **in-memory lijst**, waardoor data na een herstart weg was.
- `product_created` / `product_updated` worden **één keer** en persistent gepubliceerd (voorheen dubbel).
- **FR9 – betrouwbare leveranciers:** een nieuwe leverancier is `verified = false`. `POST /suppliers/:id/verify` verifieert hem
  (`supplier_verified`). Een niet-geverifieerde leverancier krijgt `403` bij het toevoegen van een product.
- Velden uitgebreid met `description`, `manufacturer`, `initialStock`. Voorraad wordt na het aanmaken door warehouse beheerd.
- `GET /products/:id` en `/health` toegevoegd.

## 8. Customer + externe integratie

**Bestanden:** `customer/server.js`, `customer/dbService.js`, `customer/dbRepository.js`, `customer/customerImport.js`, `external-system/`.

### Ad hoc integratie met het externe klantsysteem (EIP)

De opdracht zegt dat het bestaande klantsysteem elke nacht een CSV-export beschikbaar stelt via een URL. Die URL
(Azure SAS-link) is verlopen; de opdracht staat toe om een eigen kopie te hosten. Daarom:

- **`external-customer-system`** (nginx-container, poort 8080) staat voor het externe systeem en serveert
  `external-system/fake_customer_data_export.csv`. Aan het eind staan **2 bewust ongeldige regels** voor de demo.
- `customerImport.js`:
  1. **File Transfer + Channel Adapter** – haalt het bestand op met HTTP GET (`CUSTOMER_EXPORT_URL`).
  2. **Message Translator** – zet een CSV-regel (extern formaat, kolomnamen met spaties) om naar ons `Customer`-model.
  3. **Invalid Message Channel** – regels die niet valideren (geen achternaam/adres) gaan naar de queue `customer_import_invalid`
     (zichtbaar in de RabbitMQ-UI) in plaats van stil te verdwijnen.
  4. **Idempotent Receiver** – bestaande klanten worden overgeslagen; twee keer importeren is onschadelijk.
  5. **Event Message** – elke nieuwe klant wordt gepubliceerd als `customer_created`, zodat de order service hem kent.
- Planning: elke nacht om `IMPORT_HOUR` (02:00), 15 s na het opstarten (zodat de andere queues al bestaan), en `POST /customer/import`.
- `GET /customer/import/last` toont het resultaat, `POST /customer/republish` stuurt alle klanten opnieuw (re-sync replica).
- De oude `csvReader.js` (las een lokaal gemount bestand met de `xlsx`-library) is verwijderd.

### Overig

- `customer_created` / `customer_updated` / `customer_deleted` worden nu gepubliceerd en door order geconsumeerd
  (voorheen werd `customer_imported` gepubliceerd waar niemand naar luisterde).
- Tracking-view `CustomerOrder` wordt gevuld vanuit `order_created`, `order_status_updated` en `shipment_dispatched` (vervoerder + trackingcode) – FR6/FR10.
- **FR7 notificaties**: orderbevestiging, levering en annulering worden opgeslagen (`GET /customer/:id/notifications`) en gelogd.
  In een echt systeem zou hier een e-mail/SMS-provider worden aangeroepen. Bij een replay worden geen notificaties verstuurd.

## 9. Docker, dependencies en opruimen

- `docker-compose.yml`: healthchecks voor elke service (`/health`), services starten pas als RabbitMQ en MySQL gezond zijn,
  externe klantsysteem toegevoegd, CSV-volumes en ongebruikte `rabbitmq_data`-volume verwijderd.
  De healthchecks gebruiken `127.0.0.1` en niet `localhost`: in Alpine-containers wijst `localhost` naar IPv6 (`::1`),
  terwijl de services op IPv4 luisteren.
- Dockerfiles gelijkgetrokken (`node:20-alpine`, `npm install --omit=dev`) + `.dockerignore`.
- Ongebruikte packages verwijderd (`mssql`, `redis`, `uuid`, `xlsx`); alleen `amqplib`, `express`, `mysql2`.
- `README.md` vervangen (was van een ander template-project: Redis, web, api-worker).
- Postman: één nieuwe collectie met variabelen, tests en wachttijden voor eventual consistency (oude CustomerService-collectie verwijderd).
- Opgeloste bugs uit de oude code: typo `oredrProducts`, ontbrekende `await`s, ongedefinieerde `costumerId`,
  `=== null`-checks op `undefined`, `order_status_updated` werd ook gepubliceerd als er niets veranderde.

---

## 10. Testresultaat

Getest op 10-12-2026 met `docker compose down -v` + `docker compose up --build` en daarna de Postman-map
**Demo-scenario** (via newman, de command-line runner van Postman):

| | Uitgevoerd | Mislukt |
|---|---|---|
| Requests | 66 | 0 |
| Tests (assertions) | 93 | 0 |

- Alle 9 services + MySQL + RabbitMQ `healthy`.
- Import bij opstarten: 1002 regels → 1000 klanten geïmporteerd, 2 ongeldig naar `customer_import_invalid`; de order service ontving alle 1000 `customer_created`-events.
- Na de run: alle service-queues leeg, `dead_letters` leeg (geen enkel bericht kon niet verwerkt worden).
- Getest in de run: leveranciersverificatie (403 → verify → 201), volledige keten vooraf betaald tot Delivered met DHL als goedkoopste
  vervoerder, achteraf betalen (Invoiced → Paid), niet-op-voorraad → Cancelled, annuleren → Refunded + voorraad vrijgegeven,
  notificaties, tickets, event-historie (7 events → Delivered) en replay.

> Let op: de collectie gaat uit van een **verse database**. Draai vóór elke demo `docker compose down -v` en `up --build`
> en wacht ~20 seconden op de klantimport.

---

## 11. Wat moet er in het verslag en de diagrammen worden aangepast

De code is nu leidend. Controleer in het verslag (`Solution Architecture.pdf`) en `Ball.com - ArchiMate.drawio`:

1. **Technologie**: overal MySQL (geen SQL Server); geen API Gateway als die niet bestaat – of benoem hem expliciet als toekomstige uitbreiding.
2. **OrderRead** als aparte service/applicatiecomponent met eigen database toevoegen (CQRS).
3. **External Customer System** als extern applicatiecomponent met de file-transfer-integratie naar Customer (+ de EIP-patronen bij naam).
4. **Endpoints en eventnamen** gelijk maken aan de README (eventcontract-tabel). Oude namen zoals `customer_imported`, `package_created`, `order_updated`, `order_deleted` bestaan niet meer.
5. **Procesvolgorde** in het bedrijfsproces / de applicatie-sequentie: voorraad → betaling → picken → verpakken → vervoerder → levering.
6. **FR2** expliciet "1 tot 20 producten"; FR5 "minimaal 3 vervoerders, goedkoopste"; FR9 "verificatie leverancier".
7. **Event sourcing** alleen claimen voor de order-context (customer doet geen event sourcing; die heeft alleen een auditlog).
8. **DDD**: aggregates verwijzen naar elkaar via ID (Order → customerId, productId); order heeft lokale replica's (read-only kopie) van Customer en Product.
9. **Context map**: Catalog en Customer zijn *upstream* (Published Language via events), Order is *downstream* (conformist/ACL via replica);
   het externe klantsysteem → Customer met een **Anticorruption Layer** (de Message Translator).
10. **ADR's** bijwerken of toevoegen: database-per-service met least privilege, choreografie i.p.v. orchestratie,
    order is immutable (cancel i.p.v. update/delete), eigen hosting van de CSV-export.
