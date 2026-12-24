# Part A – Code review of `orderService.js`

I ran the original file against a real MongoDB with simple `Batch` and `Order` models. Where I write "I ran it", that is the actual output.

## High

### 1. `forEach(async ...)` is never awaited
**What is wrong:** `forEach` ignores the promises. The code after the loop runs before any `save()` has finished, so `needed` is still the full quantity and `lines` is still empty. Every callback also sees the full `needed`, so each batch gives stock.

**In production:** I ran a 1 kg order with three 10 kg batches.
- `allowPartial: false`: the customer gets "Insufficient stock", but all three batches go from 10000 g to 9000 g. No order exists, and 3 kg is gone.
- `allowPartial: true`: an order is saved with 0 lines and total 0, and again 3 kg is gone.

Every normal order fails and stock disappears each time. If a `save()` fails, nobody catches the error, and an unhandled rejection stops the Node process.

**Fix:** use `for...of` with `await`, inside a transaction.

### 2. Overselling when orders arrive together
**What is wrong:** the code reads `remainingGrams`, subtracts in memory, then `save()` writes the result as a fixed value. Two requests can both read 10000 and both write 9000.

**In production:** I ran 50 parallel orders of 1 kg on one 10 kg batch. All 50 were accepted and the batch still showed 9000 g. Fixing only the `forEach` does not fix this.

**Fix:** `$inc` with a `remainingGrams: { $gte: take }` condition, in a transaction, with a retry on write conflict.

### 3. Stock is reduced before we know the order will succeed
**What is wrong:** batches are saved one by one, then the shortage check runs, then the order is created. There is no transaction and no rollback.

**In production:** a rejected order, a failed `Order.create` or a crash in the middle leaves stock reduced with no order pointing to it. Nobody can tell where it went.

**Fix:** put the batch updates and the order in one transaction. Check for shortage before writing.

### 4. Reservation lasts 0.9 seconds, and nothing releases it
**What is wrong:** `Date.now()` is in milliseconds but `15 * 60` is in seconds, so the order expires after 900 ms. This file also has no code that gives stock back when the time is over.

**In production:** any check on `reservedUntil` treats every order as expired almost immediately. If no other job releases stock, every abandoned order blocks it until it rots.

**Fix:** `15 * 60 * 1000`, plus a job that finds expired orders in the database and returns their stock.

### 5. Expired stock can be delivered
**What is wrong:** `new Date('2026-11-22')` is midnight UTC, which is 05:30 in the morning in India. The rule is that the batch must be valid until 23:59:59 IST.

**In production:** a batch that expires at 06:00 IST on the 22nd is accepted for delivery on the 22nd. The customer can receive food that expired hours ago.

**Fix:** compare with `new Date(deliveryDate + 'T23:59:59+05:30')`.

### 6. Price becomes `NaN`
**What is wrong:** `product` is used in the query as a plain value and is never populated, so `batch.product.basePricePerKg` is `undefined`, and `undefined * number` is `NaN`.

**In production:** bug 1 hides this today because `lines` is empty. As soon as bug 1 is fixed, prices become `NaN` and Mongoose refuses to save the order. I have not seen the real models. If `product` is an embedded object with a price, this one does not apply.

**Fix:** read the price from a product table or config by product name.

### 7. Wrong discounts
**What is wrong:** there is no 25% limit and no distributor tier discount.

**In production:** Grade B near expiry gets 0.85 x 0.80 = 32% off, so we lose 7% of base price on each such line. Gold and Platinum distributors are charged too much.

**Fix:** apply the tier discount, then limit the total discount to 25%.

## Medium

### 8. No idempotency
**In production:** a distributor's app times out and retries, or the user double-clicks. Two orders are created and stock is reserved twice.

**Fix:** store an idempotency key with a unique index, in the same transaction as the order.

### 9. No input validation
**In production:** I ran `qtyKg: -5`. It returned a `RESERVED` order with total 0. A missing quantity turns into `NaN` and goes into the stock calculation.

**Fix:** accept only positive whole numbers, known products and grades, and real dates. Return 400 otherwise.

### 10. Decimal numbers for money and weight
**In production:** in JavaScript `2.01 * 1000` is `2009.9999999999998`, so parts of a gram are left in batches. Adding rupee decimals gives totals like `0.30000000000000004` that do not match the lines on the invoice.

**Fix:** whole grams and whole paise everywhere.

### 11. No stock history
**In production:** after bugs 1 to 3 the stock numbers are wrong, and there is no record to rebuild them from.

**Fix:** an append-only ledger written in the same transaction as each stock change.

### 12. Partial order with nothing in it
**In production:** with `allowPartial: true` and no stock at all, an empty order with total 0 is saved as `RESERVED`. The shortfall is not stored either, so the customer is not told what is missing.

**Fix:** reject when nothing can be allocated, and return the shortfall.

## Low

### 13. Sorted by harvest time, not expiry
Shelf life is fixed per product, so today both give the same order. It breaks as soon as one batch gets a different expiry, for example after cold storage. **Fix:** sort by `expiresAt`.

### 14. Shortage is a plain `Error`
The API layer cannot tell "no stock" from a real failure without reading the message text, so it probably returns 500 and clients keep retrying. **Fix:** an error with a code, returned as 409.

## What I would fix first

Bug 1. It breaks every order, even with a single user, and destroys stock data silently. Bug 2 must go out in the same release, because fixing bug 1 alone gives a service that looks fine in testing and oversells under load.
