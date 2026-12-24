const config = require('../config');
const { inTransaction } = require('../db');
const Batch = require('../models/Batch');
const LedgerEntry = require('../models/LedgerEntry');

async function addBatch({ product, grade, grams, harvestedAt }) {
  const expiresAt = new Date(harvestedAt.getTime() + config.products[product].shelfLifeMs);

  const batch = await inTransaction(async (session) => {
    const [created] = await Batch.create(
      [{ product, grade, initialGrams: grams, remainingGrams: grams, harvestedAt, expiresAt }],
      { session }
    );
    await LedgerEntry.create(
      [{ batchId: created._id, type: 'ADDED', grams, at: new Date() }],
      { session }
    );
    return created;
  });

  return {
    batchId: batch.id,
    product,
    grade,
    grams,
    remainingGrams: batch.remainingGrams,
    harvestedAt: harvestedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

module.exports = { addBatch };
