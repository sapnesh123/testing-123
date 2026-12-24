const config = require('../config');
const Batch = require('../models/Batch');
const LedgerEntry = require('../models/LedgerEntry');
const { isRealDate } = require('./orderController');

const TIME_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// POST /batches
async function createBatch(req, res) {
  const { product, grade, grams, harvestedAt } = req.body || {};

  if (!['oyster', 'button', 'dried'].includes(product)) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'product is not valid' });
  }
  if (!['A', 'B'].includes(grade)) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'grade must be A or B' });
  }
  if (!Number.isSafeInteger(grams) || grams <= 0) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'grams must be a positive whole number' });
  }
  if (typeof harvestedAt !== 'string' || !TIME_FORMAT.test(harvestedAt)) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'harvestedAt must be an ISO time with timezone' });
  }
  const harvestTime = new Date(harvestedAt);
  if (isNaN(harvestTime) || !isRealDate(harvestedAt.slice(0, 10))) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'harvestedAt is not a real time' });
  }
  // 5 minutes extra, because the clock of the sender can be a little ahead
  if (harvestTime > Date.now() + 5 * 60 * 1000) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'harvestedAt can not be in the future' });
  }


  const shelfLifeMs = config.products[product].shelfLifeHours * 60 * 60 * 1000;
  const expiresAt = new Date(harvestTime.getTime() + shelfLifeMs);

  const batch = await Batch.create({
    product,
    grade,
    initialGrams: grams,
    remainingGrams: grams,
    harvestedAt: harvestTime,
    expiresAt,
  });
  await LedgerEntry.create({ batchId: batch._id, type: 'ADDED', grams, at: new Date() });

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
