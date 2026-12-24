module.exports = {
  port: process.env.PORT || 3000,
  mongoUri:
    process.env.MONGODB_URI ||
    'mongodb://127.0.0.1:27017/perishable_stock',

  reservationMinutes: 15,

  // pricePerKg is in paise. The document gives no prices, so these are my own values.
  products: {
    oyster: { shelfLifeHours: 72, pricePerKg: 25000 },
    button: { shelfLifeHours: 120, pricePerKg: 18000 },
    dried: { shelfLifeHours: 180 * 24, pricePerKg: 120000 },
  },

  // Percent
  tierDiscount: { SILVER: 0, GOLD: 5, PLATINUM: 8 },
};
