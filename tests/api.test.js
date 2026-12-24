const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const app = require('../src/app');
const { connect } = require('../src/db');
const { releaseExpiredOrders } = require('../src/controllers/orderController');
const Batch = require('../src/models/Batch');
const Order = require('../src/models/Order');
const LedgerEntry = require('../src/models/LedgerEntry');
const Distributor = require('../src/models/Distributor');

const HOUR = 60 * 60 * 1000;
let server;
let baseUrl;
let keyCounter = 0;

before(async () => {
  // A new database for every run. It is dropped at the end.
  await connect(`mongodb://127.0.0.1:27017/perishable_test_${Date.now()}`);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  // Raw driver, because the ledger model refuses deletes.
  for (const collection of await mongoose.connection.db.collections()) {
    await collection.deleteMany({});
  }
});

async function call(method, path, body, headers = {}) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

// Date in India, `days` from today.
const indiaDate = (days = 0) =>
  new Date(Date.now() + 5.5 * HOUR + days * 24 * HOUR).toISOString().slice(0, 10);

async function addBatch(overrides = {}) {
  const res = await call('POST', '/batches', {
    product: 'oyster',
    grade: 'A',
    grams: 10000,
    harvestedAt: new Date().toISOString(),
    ...overrides,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.batchId;
}

function order(overrides = {}, headers = {}) {
  keyCounter += 1;
  return call(
    'POST',
    '/orders',
    {
      product: 'oyster',
      grade: 'A',
      grams: 1000,
      deliveryDate: indiaDate(1),
      allowPartial: false,
      ...overrides,
    },
    { 'X-Distributor-Id': 'dist-1', 'Idempotency-Key': `key-${keyCounter}`, ...headers }
  );
}

const remaining = async (id) => (await Batch.findById(id).lean()).remainingGrams;
const makeOverdue = (orderId) =>
  Order.updateOne({ _id: orderId }, { $set: { reservedUntil: new Date(Date.now() - 1000) } });
async function assertLedgerMatches() {
  const { body } = await call('GET', '/reconcile');
  assert.deepEqual(body.mismatches, []);
}

test('batch expiry is harvest time plus shelf life', async () => {
  for (const [product, hours] of [['oyster', 72], ['button', 120], ['dried', 180 * 24]]) {
    const harvestedAt = '2026-01-10T06:00:00+05:30';
    const { body } = await call('POST', '/batches', { product, grade: 'A', grams: 1, harvestedAt });
    assert.equal(new Date(body.expiresAt) - new Date(harvestedAt), hours * HOUR);
  }
});

test('order takes the batch that expires first and splits across batches', async () => {
  const later = await addBatch({ harvestedAt: new Date().toISOString() });
  const sooner = await addBatch({ harvestedAt: new Date(Date.now() - 5 * HOUR).toISOString() });

  const { status, body } = await order({ grams: 12500 });
  assert.equal(status, 201);
  assert.deepEqual(Object.keys(body), [
    'orderId', 'status', 'reservedUntil', 'lines', 'totalPaise', 'shortfallGrams',
  ]);
  assert.equal(body.status, 'RESERVED');
  assert.equal(body.shortfallGrams, 0);
  assert.deepEqual(body.lines.map((l) => [l.batchId, l.grams]), [[sooner, 10000], [later, 2500]]);
  assert.equal(body.totalPaise, body.lines.reduce((sum, l) => sum + l.amountPaise, 0));

  const minutes = (new Date(body.reservedUntil) - Date.now()) / 60000;
  assert.ok(minutes > 14.5 && minutes <= 15);
  await assertLedgerMatches();
});

test('order uses only the first batch when it is enough', async () => {
  const later = await addBatch();
  const sooner = await addBatch({ harvestedAt: new Date(Date.now() - 5 * HOUR).toISOString() });
  const { body } = await order({ grams: 10000 });
  assert.deepEqual(body.lines.map((l) => l.batchId), [sooner]);
  assert.equal(await remaining(later), 10000);
});

test('confirm and release at the same time: only one wins', async () => {
  const id = await addBatch();
  for (let i = 0; i < 10; i += 1) {
    const { orderId } = (await order()).body;
    await Order.updateOne({ _id: orderId }, { reservedUntil: new Date(Date.now() + 15) });
    await Promise.all([
      call('POST', `/orders/${orderId}/confirm`),
      new Promise((resolve) => setTimeout(resolve, 16)).then(releaseExpiredOrders),
    ]);
    const types = (await LedgerEntry.find({ orderId })).map((e) => e.type);
    assert.equal(types.length, 2, types.join());
  }
  assert.ok((await remaining(id)) >= 0);
  await assertLedgerMatches();
});

test('grades are never mixed', async () => {
  const gradeB = await addBatch({ grade: 'B' });
  assert.equal((await order({ grade: 'A' })).status, 409);
  assert.equal(await remaining(gradeB), 10000);
});

test('short stock: rejected without allowPartial, partly filled with it', async () => {
  const id = await addBatch({ grams: 3000 });

  const rejected = await order({ grams: 5000 });
  assert.equal(rejected.status, 409);
  assert.deepEqual(rejected.body, { error: 'INSUFFICIENT_STOCK' });
  assert.equal(await remaining(id), 3000);

  const partial = await order({ grams: 5000, allowPartial: true });
  assert.equal(partial.status, 201);
  assert.equal(partial.body.shortfallGrams, 2000);
  assert.equal(await remaining(id), 0);

  // Nothing at all left: an order with no lines makes no sense.
  assert.equal((await order({ allowPartial: true })).status, 409);
});

test('batch must be valid until 23:59:59 IST of the delivery day', async () => {
  const endOfDay = new Date(`${indiaDate(1)}T23:59:59+05:30`).getTime();
  const harvestFor = (expiry) => new Date(expiry - 72 * HOUR).toISOString();

  await addBatch({ harvestedAt: harvestFor(endOfDay - 1000) });
  assert.equal((await order()).status, 409, 'expires one second too early');
  assert.equal((await order({ deliveryDate: indiaDate(0) })).status, 201, 'fine for the day before');

  const valid = await addBatch({ harvestedAt: harvestFor(endOfDay) });
  assert.equal((await order()).body.lines[0].batchId, valid);
});

test('tier comes from the distributor, unknown distributors are silver', async () => {
  await Distributor.create({ _id: 'gold-1', tier: 'GOLD' });
  await addBatch();
  assert.equal((await order({}, { 'X-Distributor-Id': 'gold-1' })).body.totalPaise, 23750);
  assert.equal((await order({}, { 'X-Distributor-Id': 'nobody' })).body.totalPaise, 25000);
});

test('same key and body returns the original response and takes stock once', async () => {
  const id = await addBatch();
  const headers = { 'Idempotency-Key': 'same' };
  const first = await order({}, headers);
  assert.deepEqual(await order({}, headers), first);
  assert.equal(await remaining(id), 9000);

  const reused = await order({ grams: 2000 }, headers);
  assert.equal(reused.status, 422);
  assert.deepEqual(reused.body, { error: 'IDEMPOTENCY_KEY_REUSED' });

  // Keys belong to a distributor.
  const other = await order({}, { ...headers, 'X-Distributor-Id': 'dist-2' });
  assert.notEqual(other.body.orderId, first.body.orderId);
});

test('a rejected order is also replayed with the same answer', async () => {
  const headers = { 'Idempotency-Key': 'rejected' };
  assert.equal((await order({}, headers)).status, 409);
  await addBatch();
  assert.equal((await order({}, headers)).status, 409);
});

test('20 parallel requests with one key create one order', async () => {
  const id = await addBatch();
  const responses = await Promise.all(
    Array.from({ length: 20 }, () => order({}, { 'Idempotency-Key': 'parallel' }))
  );
  assert.deepEqual(new Set(responses.map((r) => r.status)), new Set([201]));
  assert.equal(new Set(responses.map((r) => r.body.orderId)).size, 1);
  assert.equal(await remaining(id), 9000);
  assert.equal(await Order.countDocuments(), 1);
});

test('50 parallel orders never take more than the stock', async () => {
  const id = await addBatch({ grams: 10000 });
  const responses = await Promise.all(Array.from({ length: 50 }, () => order()));
  assert.equal(responses.filter((r) => r.status === 201).length, 10);
  assert.equal(responses.filter((r) => r.status === 409).length, 40);
  assert.equal(await remaining(id), 0);
  await assertLedgerMatches();
});

test('parallel orders split across batches never oversell', async () => {
  await addBatch({ grams: 5500 });
  await addBatch({ grams: 4500 });
  const responses = await Promise.all(
    Array.from({ length: 50 }, () => order({ grams: 1300, allowPartial: true }))
  );
  const lines = responses.filter((r) => r.status === 201).flatMap((r) => r.body.lines);
  assert.equal(lines.reduce((sum, l) => sum + l.grams, 0), 10000);
  await assertLedgerMatches();
});

test('confirm works, and confirming twice changes nothing', async () => {
  const id = await addBatch();
  const { orderId } = (await order()).body;
  for (let i = 0; i < 2; i += 1) {
    const { status, body } = await call('POST', `/orders/${orderId}/confirm`);
    assert.equal(status, 200);
    assert.equal(body.status, 'CONFIRMED');
  }
  assert.equal(await LedgerEntry.countDocuments({ type: 'CONFIRMED' }), 1);

  await makeOverdue(orderId);
  await releaseExpiredOrders();
  assert.equal(await remaining(id), 9000, 'confirmed orders are never released');
  await assertLedgerMatches();
});

test('late confirm gives 410 and returns the stock', async () => {
  const id = await addBatch();
  const { orderId } = (await order()).body;
  await makeOverdue(orderId);
  for (let i = 0; i < 2; i += 1) {
    const { status, body } = await call('POST', `/orders/${orderId}/confirm`);
    assert.equal(status, 410);
    assert.deepEqual(body, { error: 'RESERVATION_EXPIRED' });
  }
  assert.equal(await remaining(id), 10000);
  await assertLedgerMatches();
});

test('overdue orders are released and give their stock back', async () => {
  const id = await addBatch();
  const overdue = (await order()).body.orderId;
  await order();
  await makeOverdue(overdue);

  await releaseExpiredOrders();
  assert.equal(await remaining(id), 9000); // only the overdue one
  assert.equal((await Order.findById(overdue)).status, 'EXPIRED');
  await assertLedgerMatches();
});

test('releasing from several places at once returns the stock only once', async () => {
  const id = await addBatch();
  const { orderId } = (await order()).body;
  await makeOverdue(orderId);
  await Promise.all([
    releaseExpiredOrders(),
    releaseExpiredOrders(),
    call('POST', `/orders/${orderId}/confirm`),
    call('POST', `/orders/${orderId}/confirm`),
  ]);
  assert.equal(await remaining(id), 10000);
  assert.equal(await LedgerEntry.countDocuments({ type: 'RELEASED' }), 1);
});

test('reconcile reports a batch that was changed by hand', async () => {
  const id = await addBatch();
  await addBatch();
  await Batch.updateOne({ _id: id }, { $set: { remainingGrams: 9999 } });
  const { body } = await call('GET', '/reconcile');
  assert.equal(body.ok, false);
  assert.deepEqual(body.mismatches, [{ batchId: id, ledgerGrams: 10000, batchGrams: 9999 }]);
});

test('ledger entries cannot be updated or deleted', async () => {
  await addBatch();
  const entry = await LedgerEntry.findOne();
  entry.grams = 1;
  const attempts = {
    updateOne: () => LedgerEntry.updateOne({}, { grams: 1 }),
    updateMany: () => LedgerEntry.updateMany({}, { grams: 1 }),
    findOneAndUpdate: () => LedgerEntry.findOneAndUpdate({}, { grams: 1 }),
    replaceOne: () => LedgerEntry.replaceOne({}, { grams: 1 }),
    deleteOne: () => LedgerEntry.deleteOne({}),
    deleteMany: () => LedgerEntry.deleteMany({}),
    findOneAndDelete: () => LedgerEntry.findOneAndDelete({}),
    save: () => entry.save(),
    documentDelete: () => entry.deleteOne(),
  };
  for (const [name, attempt] of Object.entries(attempts)) {
    await assert.rejects(async () => attempt(), /append-only/, name);
  }
  assert.equal((await LedgerEntry.findOne()).grams, 10000);
});

test('invalid input gives 400', async () => {
  const badOrders = [
    { product: 'shiitake' }, { product: 'constructor' }, { grade: 'C' },
    { grams: 0 }, { grams: -5 }, { grams: 1.5 }, { grams: '1000' }, { grams: null },
    { deliveryDate: '2026-02-30' }, { deliveryDate: '22-11-2026' }, { deliveryDate: undefined },
    { deliveryDate: indiaDate(-1) }, { allowPartial: 'yes' }, { grade: { $ne: 'A' } },
  ];
  for (const bad of badOrders) assert.equal((await order(bad)).status, 400, JSON.stringify(bad));

  assert.equal((await order({}, { 'X-Distributor-Id': '' })).status, 400);
  assert.equal((await order({}, { 'Idempotency-Key': '' })).status, 400);

  const batch = { product: 'oyster', grade: 'A', grams: 1000 };
  const future = new Date(Date.now() + HOUR).toISOString();
  for (const harvestedAt of [undefined, 'yesterday', '2026-01-10T06:00:00', '2026-02-30T06:00:00Z', 1, future]) {
    assert.equal((await call('POST', '/batches', { ...batch, harvestedAt })).status, 400, String(harvestedAt));
  }

  const broken = await fetch(`${baseUrl}/batches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"product":',
  });
  assert.equal(broken.status, 400);
  assert.equal((await call('POST', '/orders/abc/confirm')).status, 400);
  assert.equal((await call('POST', `/orders/${'a'.repeat(24)}/confirm`)).status, 404);
});
