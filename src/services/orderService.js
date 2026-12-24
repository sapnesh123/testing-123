const crypto = require('node:crypto');
const config = require('../config');
const { inTransaction } = require('../db');
const { ApiError, invalidInput } = require('../errors');
const { planAllocation } = require('../domain/allocation');
const { lineAmountPaise } = require('../domain/pricing');
const { endOfDeliveryDay } = require('../domain/deliveryDate');
const Batch = require('../models/Batch');
const Order = require('../models/Order');
const LedgerEntry = require('../models/LedgerEntry');
const Distributor = require('../models/Distributor');
const IdempotencyRecord = require('../models/IdempotencyRecord');

const DUPLICATE_KEY = 11000;

// Returns { status, body }. Both are stored, so a retry gets the same answer again.
async function placeOrder(input) {
  const requestHash = hashRequest(input);
  try {
    return await inTransaction(async (session) => {
      const previous = await findPreviousResponse(input, requestHash, session);
      if (previous) return previous;

      const response = await reserveStock(input, session);

      // Same transaction as the stock change: either both are saved or neither is.
      await IdempotencyRecord.create(
        [
          {
            distributorId: input.distributorId,
            key: input.idempotencyKey,
            requestHash,
            responseStatus: response.status,
            responseBody: response.body,
          },
        ],
        { session }
      );
      return response;
    });
  } catch (err) {
    // Two requests with the same key ran together and the other one saved first.
    // Our transaction is rolled back, so answer with what the other one stored.
    if (err.code === DUPLICATE_KEY) {
      const previous = await findPreviousResponse(input, requestHash, null);
      if (previous) return previous;
    }
    throw err;
  }
}

async function reserveStock(input, session) {
  const { distributorId, product, grade, grams, deliveryDate, allowPartial } = input;
  const now = new Date(); // read again on every retry of the transaction
  const validUntil = endOfDeliveryDay(deliveryDate);
  if (validUntil < now) throw invalidInput('deliveryDate is in the past');

  const batches = await Batch.find({
    product,
    grade,
    expiresAt: { $gte: validUntil },
    remainingGrams: { $gt: 0 },
  })
    .sort({ expiresAt: 1, _id: 1 })
    .session(session)
    .lean();

  const { picks, shortfallGrams } = planAllocation(batches, grams);
  if (picks.length === 0 || (shortfallGrams > 0 && !allowPartial)) {
    return { status: 409, body: { error: 'INSUFFICIENT_STOCK' } };
  }

  const tier = await getTier(distributorId, session);
  const lines = picks.map((pick) => ({
    batchId: pick.batch._id,
    grams: pick.grams,
    amountPaise: lineAmountPaise({
      product,
      grade,
      tier,
      grams: pick.grams,
      expiresAt: pick.batch.expiresAt,
      now,
    }),
  }));

  for (const line of lines) {
    const result = await Batch.updateOne(
      { _id: line.batchId, remainingGrams: { $gte: line.grams } },
      { $inc: { remainingGrams: -line.grams } },
      { session }
    );
    if (result.modifiedCount !== 1) throw new Error('Stock changed during allocation');
  }

  const [order] = await Order.create(
    [
      {
        distributorId,
        product,
        grade,
        requestedGrams: grams,
        deliveryDate,
        status: 'RESERVED',
        reservedUntil: new Date(now.getTime() + config.reservationMs),
        lines,
        totalPaise: lines.reduce((sum, line) => sum + line.amountPaise, 0),
        shortfallGrams,
      },
    ],
    { session }
  );
  await writeLedger(order, 'RESERVED', now, session);

  return { status: 201, body: toResponse(order) };
}

async function confirmOrder(orderId) {
  const result = await inTransaction(async (session) => {
    const now = new Date();
    const confirmed = await Order.findOneAndUpdate(
      { _id: orderId, status: 'RESERVED', reservedUntil: { $gt: now } },
      { $set: { status: 'CONFIRMED' } },
      { session, returnDocument: 'after' }
    );
    if (confirmed) {
      await writeLedger(confirmed, 'CONFIRMED', now, session);
      return { order: confirmed };
    }

    const order = await Order.findById(orderId).session(session);
    if (!order) return { notFound: true };
    if (order.status === 'CONFIRMED') return { order }; // confirming twice is harmless

    // Too late. Do not wait for the background job, give the stock back now.
    await releaseIfExpired(orderId, now, session);
    return { expired: true };
  });

  if (result.notFound) throw new ApiError(404, 'ORDER_NOT_FOUND');
  if (result.expired) throw new ApiError(410, 'RESERVATION_EXPIRED');
  return toResponse(result.order);
}

// Finds overdue orders from the database, so nothing is lost when the server restarts.
async function releaseExpiredOrders() {
  const overdue = await Order.find({ status: 'RESERVED', reservedUntil: { $lte: new Date() } })
    .sort({ reservedUntil: 1 })
    .limit(500)
    .select('_id')
    .lean();

  let released = 0;
  for (const { _id } of overdue) {
    try {
      const done = await inTransaction((session) => releaseIfExpired(_id, new Date(), session));
      if (done) released += 1;
    } catch (err) {
      // One bad order must not block the others. It is picked up again next time.
      console.error(`Could not release order ${_id}:`, err);
    }
  }
  return released;
}

// The status check in the filter makes sure an order is released only once,
// even if several servers (or a confirm) try at the same time.
async function releaseIfExpired(orderId, now, session) {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, status: 'RESERVED', reservedUntil: { $lte: now } },
    { $set: { status: 'EXPIRED' } },
    { session, returnDocument: 'after' }
  );
  if (!order) return false;

  for (const line of order.lines) {
    await Batch.updateOne(
      { _id: line.batchId },
      { $inc: { remainingGrams: line.grams } },
      { session }
    );
  }
  await writeLedger(order, 'RELEASED', now, session);
  return true;
}

function writeLedger(order, type, at, session) {
  return LedgerEntry.insertMany(
    order.lines.map((line) => ({
      batchId: line.batchId,
      orderId: order._id,
      type,
      grams: line.grams,
      at,
    })),
    { session }
  );
}

async function findPreviousResponse({ distributorId, idempotencyKey }, requestHash, session) {
  const record = await IdempotencyRecord.findOne({ distributorId, key: idempotencyKey })
    .session(session)
    .lean();
  if (!record) return null;
  if (record.requestHash !== requestHash) throw new ApiError(422, 'IDEMPOTENCY_KEY_REUSED');
  return { status: record.responseStatus, body: record.responseBody };
}

async function getTier(distributorId, session) {
  const distributor = await Distributor.findById(distributorId).session(session).lean();
  return distributor ? distributor.tier : 'SILVER';
}

// Hashes the parsed values, so spacing or field order in the JSON does not matter.
function hashRequest({ product, grade, grams, deliveryDate, allowPartial }) {
  const values = JSON.stringify([product, grade, grams, deliveryDate, allowPartial]);
  return crypto.createHash('sha256').update(values).digest('hex');
}

function toResponse(order) {
  return {
    orderId: order.id,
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

module.exports = { placeOrder, confirmOrder, releaseExpiredOrders };
