const config = require('../config');

// Everything is BigInt until the end, so no float ever touches the money.
function lineAmountPaise({ product, grade, tier, grams, expiresAt, now }) {
  const nearExpiry = expiresAt.getTime() - now.getTime() < config.nearExpiryMs;

  const gradePct = 100 - config.gradeDiscount[grade];
  const tierPct = 100 - config.tierDiscount[tier];
  const expiryPct = 100 - (nearExpiry ? config.nearExpiryDiscount : 0);

  // paise x 1000 (because the price is per kg and the quantity is in grams)
  const base = BigInt(grams) * BigInt(config.products[product].basePaisePerKg);

  const discounted = divideRoundHalfUp(
    base * BigInt(gradePct) * BigInt(tierPct) * BigInt(expiryPct),
    1000n * 100n * 100n * 100n
  );

  // Rounded up: rounding down would push the discount slightly above 25%.
  const minimum = divideRoundUp(base * BigInt(100 - config.maxDiscount), 1000n * 100n);

  return Number(discounted > minimum ? discounted : minimum);
}

function divideRoundHalfUp(a, b) {
  return (a + b / 2n) / b;
}

function divideRoundUp(a, b) {
  return (a + b - 1n) / b;
}

module.exports = { lineAmountPaise };
