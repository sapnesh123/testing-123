const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema(
  {
    distributorId: { type: String, required: true },
    product: { type: String, required: true },
    grade: { type: String, required: true },
    requestedGrams: { type: Number, required: true },
    deliveryDate: { type: String, required: true }, // IST calendar date, YYYY-MM-DD
    status: { type: String, enum: ['RESERVED', 'CONFIRMED', 'EXPIRED'], required: true },
    reservedUntil: { type: Date, required: true },
    lines: [
      {
        _id: false,
        batchId: { type: mongoose.ObjectId, required: true },
        grams: { type: Number, required: true },
        amountPaise: { type: Number, required: true },
      },
    ],
    totalPaise: { type: Number, required: true },
    shortfallGrams: { type: Number, required: true },
  },
  { timestamps: true }
);

// Used by the job that releases expired reservations.
orderSchema.index({ status: 1, reservedUntil: 1 });

module.exports = mongoose.model('Order', orderSchema);
