const HOUR_MS = 60 * 60 * 1000;

module.exports = {
  port: Number(process.env.PORT) || 3000,
  mongoUri:
    process.env.MONGODB_URI ||
    'mongodb://127.0.0.1:27018/perishable_stock?replicaSet=rs0',

  reservationMs: 15 * 60 * 1000,
  sweepIntervalMs: 5 * 1000,

  // Base prices are not given in the brief; these are placeholders (paise per kg).
  products: {
    oyster: { shelfLifeMs: 72 * HOUR_MS, basePaisePerKg: 25000 },
    button: { shelfLifeMs: 120 * HOUR_MS, basePaisePerKg: 18000 },
    dried: { shelfLifeMs: 180 * 24 * HOUR_MS, basePaisePerKg: 120000 },
  },

  grades: ['A', 'B'],

  // Percentages, whole numbers only.
  gradeDiscount: { A: 0, B: 15 },
  tierDiscount: { SILVER: 0, GOLD: 5, PLATINUM: 8 },
  nearExpiryDiscount: 20,
  nearExpiryMs: 24 * HOUR_MS,
  maxDiscount: 25,
};
