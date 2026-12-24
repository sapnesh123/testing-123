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
