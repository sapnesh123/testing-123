# Perishable Stock & Order Allocation

Node.js, Express and MongoDB API that keeps stock in batches, reserves it for orders and releases it when an order is not confirmed in 15 minutes.

- Part A: [REVIEW.md](REVIEW.md)
- Part B: this repo
- Part C: not started
- Part D: recording link to be added

## How to run

Needs Node 20.19 or newer. MongoDB must run as a **replica set**, because transactions do not work on a standalone server. The API refuses to start without it.

```bash
npm install

# MongoDB on port 27018, choose one:
npm run mongo            # no Docker needed, keep this terminal open
docker compose up -d     # or with Docker

npm start                # API on http://localhost:3000
```

The first `npm run mongo` or `npm test` may download a MongoDB binary, which takes a few minutes.

| Command | What it does |
|---|---|
| `npm test` | All tests. Starts its own temporary MongoDB. |
| `npm run race` or `node scripts/race.js` | 10 kg stock, 50 parallel orders of 1 kg. Needs MongoDB running, but not the API. |
| `npm run seed` | Adds `dist-silver`, `dist-gold` and `dist-platinum`. |

Settings: `PORT` (default 3000) and `MONGODB_URI` (default `mongodb://127.0.0.1:27018/perishable_stock?replicaSet=rs0`).

The race script starts the API inside its own process and uses a new temporary database each time, so old stock cannot change the result.

## Where things are

```
Server.js                 connects, starts the API and the release job
src/app.js                routes and error handling
src/validation.js         input checks
src/config.js             products, prices, discounts, times
src/db.js                 connection and the transaction helper
src/reservationJob.js     runs the release every 5 seconds
src/domain/               pure rules: pricing, allocation, delivery date
src/services/             the database work for batches, orders, reconcile
src/models/               collections and indexes
```

## How it works

**No overselling.** Placing an order is one transaction: read batches, reduce stock, save the order, write the ledger, save the idempotency record. If two orders change the same batch together, MongoDB lets one through and aborts the other. The aborted one runs again from the start and sees the new stock. The update also has a `remainingGrams >= grams` condition as a second check.

**Idempotency.** There is a unique index on distributor + key. The response is saved in the same transaction as the stock change, so there can never be an order without its key or a key without its order.

**Expiry.** `reservedUntil` is in the database, not in a timer. The job looks for overdue orders at startup and every 5 seconds, so a restart loses nothing. Confirming too late also returns the stock at once. The order status is part of the update condition, so stock is returned only once.

**Ledger.** `ADDED` and `RELEASED` add stock, `RESERVED` removes it, and `CONFIRMED` does not change it because it already left at `RESERVED`. The model refuses updates and deletes.

**Pricing.** Discounts are multiplied in the order given, using integers, and rounded once per line to the nearest paisa. When the 25% limit applies, the amount is rounded up so that the limit is never crossed.

## Things in the document that did not add up

1. **Base prices are not given.** I used 25000 (oyster), 18000 (button) and 120000 (dried) paise per kg. They are in `src/config.js`.
2. **No way to create distributors or set their tier.** Tiers are in a `distributors` collection, filled by `npm run seed`. An unknown distributor is treated as Silver (0%) and not rejected, because the contract has no error for it.
3. **Is Grade B's 15% part of the 25% limit?** The document says total discount on *any line* compared to *base price*, so I included it. Grade B near expiry therefore pays 75% of base, not 68%.
4. **The 24-hour discount is only possible for same-day delivery.** A batch must be valid until the end of the delivery day, and for tomorrow that is already 24 hours or more away. I followed both rules as written.
5. **The sample response does not match the sample request** (10000 g line for a 12500 g order, shortfall 0). I used it only for the field names.

## Assumptions

- A batch that expires exactly at 23:59:59 IST on the delivery day can be used.
- `allowPartial: true` with no stock at all returns 409, not an empty order.
- `allowPartial` is optional and is `false` by default.
- "Original response" also covers 409. To try again after new stock arrives, the client must send a new key. 400 responses are not saved.
- A repeated request returns the original body even if the order has since expired.
- The same key from two different distributors is two different requests.
- Delivery dates in the past and harvest times in the future return 400. `harvestedAt` must have a timezone.
- Confirming twice returns 200 both times. An unknown order returns 404.
- `POST /batches` returns 201 with `batchId`, `expiresAt` and the values sent. `GET /reconcile` returns `{ ok, batchesChecked, mismatches: [{ batchId, ledgerGrams, batchGrams }] }`. The document does not define either.

## Finished

- All four endpoints and all the business rules in Part B
- Race script
- Tests for allocation, pricing and the IST rule, plus API tests for idempotency, parallel orders, expiry, ledger and reconcile

## Skipped

- **Login.** `X-Distributor-Id` is trusted as it is, and confirm does not check who owns the order. This must be added before real use.
- **Database-level ledger protection.** The model blocks changes, but someone with direct database access can still edit it. In production I would give the app's database user only insert and read rights on that collection.
- **High load on one batch.** Orders for the same batch wait for each other through retries. That is correct but slower as traffic grows. A queue per product would be the next step.
- **Reconcile reads the full ledger.** With a big ledger it needs saved daily totals.
- The Docker file is written but not tested, because I do not have Docker on this machine.
