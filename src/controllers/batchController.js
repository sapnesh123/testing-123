const config = require('../config');
const { inTransaction } = require('../db');
const Batch = require('../models/Batch');
const LedgerEntry = require('../models/LedgerEntry');
const { isRealDate } = require('./orderController');

// 2026-11-21T06:00:00+05:30 (the timezone at the end is required)
const TIME_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// POST /batches
async function createBatch(req, res) {
  const { product, grade, grams, harvestedAt } = req.body || {};
  const badRequest = (message) => res.status(400).json({ error: 'INVALID_INPUT', message });

  if (!['oyster', 'button', 'dried'].includes(product)) return badRequest('product is not valid');
  if (!['A', 'B'].includes(grade)) return badRequest('grade must be A or B');
  if (!Number.isSafeInteger(grams) || grams <= 0) {
    return badRequest('grams must be a positive whole number');
  }
  if (typeof harvestedAt !== 'string' || !TIME_FORMAT.test(harvestedAt)) {
    return badRequest('harvestedAt must be an ISO time with timezone');
  }
  const harvestTime = new Date(harvestedAt);
  if (isNaN(harvestTime) || !isRealDate(harvestedAt.slice(0, 10))) {
    return badRequest('harvestedAt is not a real time');
  }
  // 5 minutes extra, because the clock of the sender can be a little ahead
  if (harvestTime > Date.now() + 5 * 60 * 1000) {
    return badRequest('harvestedAt can not be in the future');
  }

  // expiry = harvest time + shelf life
  const shelfLifeMs = config.products[product].shelfLifeHours * 60 * 60 * 1000;
  const expiresAt = new Date(harvestTime.getTime() + shelfLifeMs);

  // The batch and its ledger entry are saved together, or not at all.
  const batch = await inTransaction(async (session) => {
    const newBatch = new Batch({
      product,
      grade,
      initialGrams: grams,
      remainingGrams: grams,
      harvestedAt: harvestTime,
      expiresAt,
    });
    await newBatch.save({ session });

    const entry = new LedgerEntry({ batchId: newBatch._id, type: 'ADDED', grams, at: new Date() });
    await entry.save({ session });

    return newBatch;
  });

  res.status(201).json({
    batchId: batch._id,
    product,
    grade,
    grams,
    remainingGrams: grams,
    harvestedAt: harvestTime,
    expiresAt,
  });
}

module.exports = { createBatch };
