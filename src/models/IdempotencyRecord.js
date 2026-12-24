const mongoose = require('mongoose');

const idempotencySchema = new mongoose.Schema(
  {
    distributorId: { type: String, required: true },
    key: { type: String, required: true },
    requestHash: { type: String, required: true },
    responseStatus: { type: Number, required: true },
    responseBody: { type: Object, required: true },
  },
  { timestamps: true }
);

idempotencySchema.index({ distributorId: 1, key: 1 }, { unique: true });

module.exports = mongoose.model('IdempotencyRecord', idempotencySchema);
