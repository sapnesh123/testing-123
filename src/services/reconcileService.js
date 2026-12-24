const { inTransaction } = require('../db');
const Batch = require('../models/Batch');
const LedgerEntry = require('../models/LedgerEntry');

// CONFIRMED does not change the stock: it already left when it was RESERVED.
const EFFECT = { ADDED: 1, RELEASED: 1, RESERVED: -1, CONFIRMED: 0 };

async function reconcile() {
  // Both reads use one snapshot. Otherwise an order placed between them looks like a mismatch.
  const { totals, batches } = await inTransaction(async (session) => ({
    totals: await LedgerEntry.aggregate([
      { $group: { _id: { batchId: '$batchId', type: '$type' }, grams: { $sum: '$grams' } } },
    ]).session(session),
    batches: await Batch.find().select('remainingGrams').session(session).lean(),
  }));

  const ledgerGrams = new Map();
  for (const { _id, grams } of totals) {
    const id = _id.batchId.toString();
    ledgerGrams.set(id, (ledgerGrams.get(id) || 0) + EFFECT[_id.type] * grams);
  }
  const batchGrams = new Map(batches.map((b) => [b._id.toString(), b.remainingGrams]));

  // Union of both sides, so a batch that is missing from either one is also reported.
  const mismatches = [];
  for (const batchId of new Set([...ledgerGrams.keys(), ...batchGrams.keys()])) {
    const expected = ledgerGrams.get(batchId) ?? null;
    const actual = batchGrams.get(batchId) ?? null;
    if (expected !== actual) {
      mismatches.push({ batchId, ledgerGrams: expected, batchGrams: actual });
    }
  }

  return { ok: mismatches.length === 0, batchesChecked: batchGrams.size, mismatches };
}

module.exports = { reconcile };
