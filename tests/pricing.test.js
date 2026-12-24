const test = require('node:test');
const assert = require('node:assert/strict');
const { lineAmountPaise } = require('../src/domain/pricing');

const now = new Date('2026-11-21T10:00:00+05:30');
const hoursFromNow = (h) => new Date(now.getTime() + h * 60 * 60 * 1000);

// Oyster is 25000 paise per kg, so 1 kg makes the percentages easy to read.
const price = (overrides) =>
  lineAmountPaise({
    product: 'oyster',
    grade: 'A',
    tier: 'SILVER',
    grams: 1000,
    expiresAt: hoursFromNow(48),
    now,
    ...overrides,
  });

test('grade A silver pays the base price', () => {
  assert.equal(price(), 25000);
});

test('grade B is 15% cheaper', () => {
  assert.equal(price({ grade: 'B' }), 21250);
});

test('tier discounts', () => {
  assert.equal(price({ tier: 'GOLD' }), 23750);
  assert.equal(price({ tier: 'PLATINUM' }), 23000);
});

test('discounts are applied one after another, not added up', () => {
  assert.equal(price({ grade: 'B', tier: 'PLATINUM' }), 19550); // 25000 x 0.85 x 0.92
  assert.equal(price({ tier: 'GOLD', expiresAt: hoursFromNow(10) }), 19000); // 25000 x 0.95 x 0.80
});

test('near expiry discount starts below 24 hours, not at exactly 24', () => {
  assert.equal(price({ expiresAt: hoursFromNow(24) }), 25000);
  assert.equal(price({ expiresAt: new Date(hoursFromNow(24).getTime() - 1) }), 20000);
});

test('total discount stops at 25% of the base price', () => {
  const expiresAt = hoursFromNow(10);
  assert.equal(price({ tier: 'PLATINUM', expiresAt }), 18750); // would be 26.4%
  assert.equal(price({ grade: 'B', expiresAt }), 18750); // would be 32%
  assert.equal(price({ grade: 'B', tier: 'PLATINUM', expiresAt }), 18750);
});

test('amounts are whole paise and rounding never breaks the 25% limit', () => {
  for (let grams = 1; grams <= 3000; grams += 1) {
    const amount = price({ grade: 'B', tier: 'PLATINUM', grams, expiresAt: hoursFromNow(1) });
    assert.ok(Number.isInteger(amount));
    assert.ok(amount * 1000 * 100 >= grams * 25000 * 75, `${grams} g -> ${amount}`);
  }
});
