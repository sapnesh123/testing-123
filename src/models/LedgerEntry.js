const mongoose = require('mongoose');

const ledgerSchema = new mongoose.Schema({
  batchId: { type: mongoose.ObjectId, required: true, immutable: true },
  orderId: { type: mongoose.ObjectId, immutable: true }, // empty for ADDED
  type: {
    type: String,
    enum: ['ADDED', 'RESERVED', 'RELEASED', 'CONFIRMED'],
    required: true,
    immutable: true,
  },
  grams: { type: Number, required: true, immutable: true }, // always positive
  at: { type: Date, required: true, immutable: true },
});

// An order can reserve, release or confirm a batch only once.
// If a bug ever tried to release twice, the insert fails and the transaction rolls back.
ledgerSchema.index(
  { orderId: 1, batchId: 1, type: 1 },
  { unique: true, partialFilterExpression: { orderId: { $exists: true } } }
);

function refuse() {
  throw new Error('Ledger is append-only');
}

ledgerSchema.pre(
  [
    'updateOne',
    'updateMany',
    'replaceOne',
    'findOneAndUpdate',
    'findOneAndReplace',
    'findOneAndDelete',
    'deleteOne',
    'deleteMany',
  ],
  { document: true, query: true },
  refuse
);
ledgerSchema.pre('save', function () {
  if (!this.isNew) refuse();
});

module.exports = mongoose.model('LedgerEntry', ledgerSchema, 'ledger');
