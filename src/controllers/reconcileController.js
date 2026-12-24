const { inTransaction } = require('../db');
const Batch = require('../models/Batch');
const LedgerEntry = require('../models/LedgerEntry');

// GET /reconcile
async function reconcile(req, res) {
  // One transaction, so both reads show the same moment.
  // Otherwise an order placed between them would look like a mismatch.
  const { batches, entries } = await inTransaction(async (session) => {
    const batches = await Batch.find().session(session);
    const entries = await LedgerEntry.find().session(session).lean();
    return { batches, entries };
  });

  // Stock according to the ledger: { batchId: grams }
  const ledgerStock = {};
  for (const { batchId, type, grams } of entries) {
    if (ledgerStock[batchId] === undefined) ledgerStock[batchId] = 0;

    if (type === 'ADDED' || type === 'RELEASED') ledgerStock[batchId] += grams;
    if (type === 'RESERVED') ledgerStock[batchId] -= grams;
    // CONFIRMED changes nothing, the stock was already taken when it was RESERVED.
  }

  // Compare it with the stock saved in each batch.
  const mismatches = [];
  for (const batch of batches) {
    const ledgerGrams = ledgerStock[batch._id] ?? 0;
    if (ledgerGrams !== batch.remainingGrams) {
      mismatches.push({ batchId: batch._id, ledgerGrams, batchGrams: batch.remainingGrams });
    }
    delete ledgerStock[batch._id];
  }

  // Whatever is left is in the ledger, but the batch itself is missing.
  for (const batchId in ledgerStock) {
    mismatches.push({ batchId, ledgerGrams: ledgerStock[batchId], batchGrams: null });
  }

  res.json({ ok: mismatches.length === 0, batchesChecked: batches.length, mismatches });
}

module.exports = { reconcile };
