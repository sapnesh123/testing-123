const mongoose = require('mongoose');
const config = require('../config');
const Batch = require('../models/Batch');
const Order = require('../models/Order');
const LedgerEntry = require('../models/LedgerEntry');
const Distributor = require('../models/Distributor');
const IdempotencyRecord = require('../models/IdempotencyRecord');

async function createOrder(req, res) {
  const distributorId = req.get('X-Distributor-Id');
  const key = req.get('Idempotency-Key');
  const { product, grade, grams, deliveryDate, allowPartial = false } = req.body || {};

  if (!distributorId || !key) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'X-Distributor-Id and Idempotency-Key headers are required' });
  }
  if (!['oyster', 'button', 'dried'].includes(product) || !['A', 'B'].includes(grade)) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'product or grade is not valid' });
  }
  if (!Number.isSafeInteger(grams) || grams <= 0) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'grams must be a positive whole number' });
  }
  if (!isRealDate(deliveryDate) || endOfDeliveryDay(deliveryDate) < new Date()) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'deliveryDate must be a real date, today or later' });
  }
  if (typeof allowPartial !== 'boolean') {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'allowPartial must be true or false' });
  }

  const requestBody = JSON.stringify([product, grade, grams, deliveryDate, allowPartial]);
  try {
    await IdempotencyRecord.create({ distributorId, key, requestBody });
  } catch (err) {
    if (err.code !== 11000) throw err;
    return sendSavedResponse(res, distributorId, key, requestBody);
  }

  let order;
  try {
    order = await placeOrder({ distributorId, product, grade, grams, deliveryDate, allowPartial });
  } catch (err) {
    await IdempotencyRecord.deleteOne({ distributorId, key });
    throw err;
  }

  let status = 409;
  let body = { error: 'INSUFFICIENT_STOCK' };
  if (order) {
    status = 201;
    body = {
      orderId: order._id,
      status: order.status,
      reservedUntil: order.reservedUntil,
      lines: order.lines,
      totalPaise: order.totalPaise,
      shortfallGrams: order.shortfallGrams,
    };
  }

  await IdempotencyRecord.updateOne(
    { distributorId, key },
    { responseStatus: status, responseBody: body }
  );
  res.status(status).json(body);
}

// Same idempotency key was used before: wait for the first request to finish (max 5 seconds)
// and send its saved response again, without creating a new order.
async function sendSavedResponse(res, distributorId, key, requestBody) {
  for (let i = 0; i < 50; i++) {
    const saved = await IdempotencyRecord.findOne({ distributorId, key });
    if (!saved) break;
    if (saved.requestBody !== requestBody) {
      return res.status(422).json({ error: 'IDEMPOTENCY_KEY_REUSED' });
    }
    if (saved.responseStatus) {
      return res.status(saved.responseStatus).json(saved.responseBody);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  res.status(409).json({ error: 'REQUEST_IN_PROGRESS' });
}

// Takes stock from the batches that expire first, calculates the price and saves a RESERVED order.
// Returns the order, or null when there is not enough stock.
async function placeOrder(input) {
  const { distributorId, product, grade, grams, deliveryDate, allowPartial } = input;
  const now = new Date();

  const filter = {
    product,
    grade,
    expiresAt: { $gte: endOfDeliveryDay(deliveryDate) },
    remainingGrams: { $gt: 0 },
  };

  const minimum = allowPartial ? 1 : grams;

  let available = 0;
  for (const batch of await Batch.find(filter)) available += batch.remainingGrams;
  if (available < minimum) return null;

  const distributor = await Distributor.findById(distributorId);
  const tier = distributor ? distributor.tier : 'SILVER';

  const lines = [];
  let needed = grams;
  let order;

  try {
    while (needed > 0) {
      const batch = await Batch.findOne(filter).sort({ expiresAt: 1, _id: 1 });
      if (!batch) break;
      const take = Math.min(batch.remainingGrams, needed);

      const updated = await Batch.findOneAndUpdate(
        { _id: batch._id, remainingGrams: { $gte: take } },
        { $inc: { remainingGrams: -take } }
      );
      if (!updated) continue;

      const hoursLeft = (batch.expiresAt - now) / (60 * 60 * 1000);
      const amountPaise = calculatePrice(product, grade, tier, take, hoursLeft);
      lines.push({ batchId: batch._id, grams: take, amountPaise });
      needed -= take;
    }

    if (grams - needed < minimum) {
      await putStockBack(lines);
      return null;
    }

    let totalPaise = 0;
    for (const line of lines) totalPaise += line.amountPaise;

    order = await Order.create({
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
  } catch (err) {
    await putStockBack(lines);
    throw err;
  }

  await writeLedger(order, 'RESERVED');
  return order;
}

async function confirmOrder(req, res) {
  const { id } = req.params;
  if (!mongoose.isObjectIdOrHexString(id)) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'order id is not valid' });
  }

  let order = await Order.findOneAndUpdate(
    { _id: id, status: 'RESERVED', reservedUntil: { $gt: new Date() } },
    { status: 'CONFIRMED' },
    { returnDocument: 'after' }
  );

  if (order) {
    await writeLedger(order, 'CONFIRMED');
  } else {
    order = await Order.findById(id);
    if (!order) return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
    if (order.status !== 'CONFIRMED') {
      await releaseOrder(id);
      return res.status(410).json({ error: 'RESERVATION_EXPIRED' });
    }
  }

  res.json({
    orderId: order._id,
    status: order.status,
    reservedUntil: order.reservedUntil,
    lines: order.lines,
    totalPaise: order.totalPaise,
    shortfallGrams: order.shortfallGrams,
  });
}

async function releaseExpiredOrders() {
  const expired = await Order.find({ status: 'RESERVED', reservedUntil: { $lte: new Date() } });

  for (const order of expired) {
    try {
      await releaseOrder(order._id);
    } catch (err) {
      console.error(`Could not release order ${order._id}:`, err);
    }
  }
}

async function releaseOrder(orderId) {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, status: 'RESERVED', reservedUntil: { $lte: new Date() } },
    { status: 'EXPIRED' },
    { returnDocument: 'after' }
  );
  if (!order) return;

  await writeLedger(order, 'RELEASED');
  await putStockBack(order.lines);
}

function calculatePrice(product, grade, tier, grams, hoursLeft) {
  const afterGrade = grade === 'B' ? 85 : 100;
  const afterTier = 100 - config.tierDiscount[tier];
  const afterExpiry = hoursLeft < 24 ? 80 : 100;

  const base = BigInt(grams) * BigInt(config.products[product].pricePerKg);
  const price = base * BigInt(afterGrade * afterTier * afterExpiry);
  const divideBy = 1000n * 100n * 100n * 100n;
  const amount = (price + divideBy / 2n) / divideBy;

  const minimum = (base * 75n + 99999n) / 100000n;

  return Number(amount > minimum ? amount : minimum);
}

function endOfDeliveryDay(deliveryDate) {
  return new Date(`${deliveryDate}T23:59:59+05:30`);
}

function isRealDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !isNaN(date) && date.toISOString().startsWith(value);
}

async function putStockBack(lines) {
  for (const line of lines) {
    await Batch.updateOne({ _id: line.batchId }, { $inc: { remainingGrams: line.grams } });
  }
}

async function writeLedger(order, type) {
  const entries = order.lines.map((line) => ({
    batchId: line.batchId,
    orderId: order._id,
    type,
    grams: line.grams,
    at: new Date(),
  }));
  await LedgerEntry.insertMany(entries);
}

module.exports = {
  createOrder,
  confirmOrder,
  releaseExpiredOrders,
  calculatePrice,
  endOfDeliveryDay,
  isRealDate,
};
