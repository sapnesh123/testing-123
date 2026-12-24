const test = require('node:test');
const assert = require('node:assert/strict');
const { calculatePrice } = require('../src/controllers/orderController');

// calculatePrice(product, grade, tier, grams, hoursLeft)
// 1 kg oyster = 25000 paise

test('base price', () => {
  assert.equal(calculatePrice('oyster', 'A', 'SILVER', 1000, 48), 25000);
});

test('grade B is 15% cheaper', () => {
  assert.equal(calculatePrice('oyster', 'B', 'SILVER', 1000, 48), 21250);
});

test('Gold gets 5% and Platinum gets 8% off', () => {
  assert.equal(calculatePrice('oyster', 'A', 'GOLD', 1000, 48), 23750);
  assert.equal(calculatePrice('oyster', 'A', 'PLATINUM', 1000, 48), 23000);
});

test('discounts are applied one after another, not added', () => {
  assert.equal(calculatePrice('oyster', 'B', 'PLATINUM', 1000, 48), 19550); // 25000 x 0.85 x 0.92
});

test('20% off below 24 hours, but not at exactly 24', () => {
  assert.equal(calculatePrice('oyster', 'A', 'SILVER', 1000, 24), 25000);
  assert.equal(calculatePrice('oyster', 'A', 'SILVER', 1000, 23.99), 20000);
});

test('total discount is never more than 25%', () => {
  assert.equal(calculatePrice('oyster', 'A', 'PLATINUM', 1000, 10), 18750); // would be 26.4%
  assert.equal(calculatePrice('oyster', 'B', 'SILVER', 1000, 10), 18750); // would be 32%
});

test('price is always whole paise, and rounding never breaks the 25% limit', () => {
  for (let grams = 1; grams <= 3000; grams++) {
    const price = calculatePrice('oyster', 'B', 'PLATINUM', grams, 1);
    assert.ok(Number.isInteger(price));
    assert.ok(price >= (grams * 25 * 75) / 100);
  }
});
