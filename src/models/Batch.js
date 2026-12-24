const mongoose = require('mongoose');

const batchSchema = new mongoose.Schema(
  {
    product: { 
      type: String,
       required: true
       },

    grade: { type: String, required: true },
    initialGrams: { type: Number, required: true },
    remainingGrams: { type: Number, required: true, min: 0 },
    harvestedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

batchSchema.index({ product: 1, grade: 1, expiresAt: 1, _id: 1 });

module.exports = mongoose.model('Batch', batchSchema);
