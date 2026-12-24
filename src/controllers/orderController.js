const mongoose = require('mongoose');
const config = require('../config');
const { inTransaction } = require('../db');
const Batch = require('../models/Batch');
const Order = require('../models/Order');
const LedgerEntry = require('../models/LedgerEntry');
const Distributor = require('../models/Distributor');
const IdempotencyRecord = require('../models/IdempotencyRecord');

// ---------- POST /orders ----------

async function createOrder(req, res) {
  const distributorId = req.get('X-Distributor-Id');
  const key = req.get('Idempotency-Key');
  const { product, grade, grams, deliveryDate, allowPartial = false } = req.body || {};
  const badRequest = (message) => res.status(400).json({ error: 'INVALID_INPUT', message });

  if (!distributorId) return badRequest('X-Distributor-Id header is required');
  if (!key) return badRequest('Idempotency-Key header is required');
  if (!['oyster', 'button', 'dried'].includes(product)) return badRequest('product is not valid');
  if (!['A', 'B'].includes(grade)) return badRequest('grade must be A or B');
  if (!Number.isSafeInteger(grams) || grams <= 0) {
    return badRequest('grams must be a positive whole number');
  }
  if (!isRealDate(deliveryDate)) return badRequest('deliveryDate must be like 2026-11-22');
  if (typeof allowPartial !== 'boolean') return badRequest('allowPartial must be true or false');

  const input = { distributorId, key, product, grade, grams, deliveryDate, allowPartial };

  let result;
  try {
    result = await inTransaction((session) => placeOrder(input, session));
  } catch (err) {
    // 11000 = duplicate key. The same request came twice at the same time and the other
    // one was saved first. Run again: now step 1 finds the saved response.
    if (err.code !== 11000) throw err;
    result = await inTransaction((session) => placeOrder(input, session));
  }

  res.status(result.status).json(result.body);
}

// All steps are in one transaction. If one step fails, everything is undone.
async function placeOrder(input, session) {
  const { distributorId, key, product, grade, grams, deliveryDate, allowPartial } = input;
  const now = new Date();

  // Step 1: was this key used before?
  const requestBody = JSON.stringify([product, grade, grams, deliveryDate, allowPartial]);
  const saved = await IdempotencyRecord.findOne({ distributorId, key }).session(session);
  if (saved && saved.requestBody === requestBody) {
    return { status: saved.responseStatus, body: saved.responseBody };
  }
  if (saved) {
    return { status: 422, body: { error: 'IDEMPOTENCY_KEY_REUSED' } };
  }

  // Step 2: find batches that are still good at the end of the delivery day.
  // The batch that expires first comes first.
  const endOfDay = endOfDeliveryDay(deliveryDate);
  if (endOfDay < now) {
    return { status: 400, body: { error: 'INVALID_INPUT', message: 'deliveryDate is in the past' } };
  }
  const batches = await Batch.find({
    product,
    grade,
    expiresAt: { $gte: endOfDay },
    remainingGrams: { $gt: 0 },
  })
    .sort({ expiresAt: 1, _id: 1 })
    .session(session);

  // Step 3: is there enough stock?
  let available = 0;
  for (const batch of batches) available += batch.remainingGrams;

  if (available === 0 || (available < grams && !allowPartial)) {
    const body = { error: 'INSUFFICIENT_STOCK' };
    await saveResponse(input, requestBody, 409, body, session);
    return { status: 409, body };
  }

  // Step 4: take stock from the batches, one by one.
  const distributor = await Distributor.findById(distributorId).session(session);
  const tier = distributor ? distributor.tier : 'SILVER';

  const lines = [];
  let needed = grams;
  let totalPaise = 0;

  for (const batch of batches) {
    if (needed === 0) break;
    const take = Math.min(batch.remainingGrams, needed);

    // The $gte condition makes sure that stock never goes below zero.
    const updated = await Batch.updateOne(
      { _id: batch._id, remainingGrams: { $gte: take } },
      { $inc: { remainingGrams: -take } },
      { session }
    );
    if (updated.modifiedCount !== 1) throw new Error('Stock changed during the order');

    const hoursLeft = (batch.expiresAt - now) / (60 * 60 * 1000);
    const amountPaise = calculatePrice(product, grade, tier, take, hoursLeft);

    lines.push({ batchId: batch._id, grams: take, amountPaise });
    totalPaise += amountPaise;
    needed -= take;
  }

  // Step 5: save the order, the ledger and the response.
  const order = new Order({
    distributorId,
    product,
    grade,
    requestedGrams: grams,
    deliveryDate,
    status: 'RESERVED',
    reservedUntil: new Date(now.getTime() + config.reservationMinutes * 60 * 1000),
    lines,
    totalPaise,
    shortfallGrams: needed,
  });
  await order.save({ session });
  await writeLedger(order, 'RESERVED', session);

  const body = orderResponse(order);
  await saveResponse(input, requestBody, 201, body, session);
  return { status: 201, body };
}

// ---------- POST /orders/:id/confirm ----------

async function confirmOrder(req, res) {
  const { id } = req.params;
  if (!mongoose.isObjectIdOrHexString(id)) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'order id is not valid' });
  }

  const result = await inTransaction(async (session) => {
    const order = await Order.findById(id).session(session);

    if (!order) return { status: 404, body: { error: 'ORDER_NOT_FOUND' } };
    if (order.status === 'CONFIRMED') return { status: 200, body: orderResponse(order) };
    if (order.status === 'EXPIRED') return { status: 410, body: { error: 'RESERVATION_EXPIRED' } };

    // Still RESERVED, but the 15 minutes are over: put the stock back.
    if (order.reservedUntil <= new Date()) {
      await releaseOrder(order, session);
      return { status: 410, body: { error: 'RESERVATION_EXPIRED' } };
    }

    order.status = 'CONFIRMED';
    await order.save({ session });
    await writeLedger(order, 'CONFIRMED', session);
    return { status: 200, body: orderResponse(order) };
  });

  res.status(result.status).json(result.body);
}

// ---------- Release expired orders ----------

// Server.js runs this at startup and then every 5 seconds.
// reservedUntil is saved in the database, so a server restart loses nothing.
async function releaseExpiredOrders() {
  const expired = await Order.find({ status: 'RESERVED', reservedUntil: { $lte: new Date() } });

  for (const { _id } of expired) {
    try {
      await inTransaction(async (session) => {
        // Read again: it may be confirmed or released since the first read.
        const order = await Order.findById(_id).session(session);
        if (order.status === 'RESERVED') await releaseOrder(order, session);
      });
    } catch (err) {
      // One bad order must not stop the others. The next run tries it again.
      console.error(`Could not release order ${_id}:`, err);
    }
  }
}

async function releaseOrder(order, session) {
  order.status = 'EXPIRED';
  await order.save({ session });

  for (const line of order.lines) {
    await Batch.updateOne(
      { _id: line.batchId },
      { $inc: { remainingGrams: line.grams } },
      { session }
    );
  }
  await writeLedger(order, 'RELEASED', session);
}

// ---------- Small functions used above ----------

// Price of one line in paise.
function calculatePrice(product, grade, tier, grams, hoursLeft) {
  // Percent the customer pays after each discount
  const afterGrade = grade === 'B' ? 85 : 100;
  const afterTier = 100 - config.tierDiscount[tier];
  const afterExpiry = hoursLeft < 24 ? 80 : 100;

  // BigInt, because these numbers get too big for a normal number.
  // Divide by 1000 (grams to kg) and by 100 for each percent.
  const base = BigInt(grams) * BigInt(config.products[product].pricePerKg);
  const price = base * BigInt(afterGrade * afterTier * afterExpiry);
  const divideBy = 1000n * 100n * 100n * 100n;
  const amount = (price + divideBy / 2n) / divideBy; // adding half = round to nearest

  // Maximum discount is 25%, so the customer pays at least 75% (rounded up).
  const minimum = (base * 75n + 99999n) / 100000n;

  return Number(amount > minimum ? amount : minimum);
}

// "2026-11-22" -> 22 Nov 2026, 23:59:59 in India
function endOfDeliveryDay(deliveryDate) {
  return new Date(`${deliveryDate}T23:59:59+05:30`);
}

function isRealDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  // JavaScript turns 30 Feb into 2 March, so check that the date did not change.
  return !isNaN(date) && date.toISOString().startsWith(value);
}

async function writeLedger(order, type, session) {
  const entries = order.lines.map((line) => ({
    batchId: line.batchId,
    orderId: order._id,
    type,
    grams: line.grams,
    at: new Date(),
  }));
  await LedgerEntry.insertMany(entries, { session });
}

async function saveResponse({ distributorId, key }, requestBody, responseStatus, responseBody, session) {
  const record = new IdempotencyRecord({
    distributorId,
    key,
    requestBody,
    responseStatus,
    responseBody,
  });
  await record.save({ session });
}

function orderResponse(order) {
  return {
    orderId: order._id.toString(),
    status: order.status,
    reservedUntil: order.reservedUntil.toISOString(),
    lines: order.lines.map((line) => ({
      batchId: line.batchId.toString(),
      grams: line.grams,
      amountPaise: line.amountPaise,
    })),
    totalPaise: order.totalPaise,
    shortfallGrams: order.shortfallGrams,
  };
}

module.exports = {
  createOrder,
  confirmOrder,
  releaseExpiredOrders,
  calculatePrice,
  endOfDeliveryDay,
  isRealDate,
};
