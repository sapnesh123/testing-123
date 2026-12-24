const test = require('node:test');
const assert = require('node:assert/strict');
const { endOfDeliveryDay, isCalendarDate } = require('../src/domain/deliveryDate');

test('delivery day ends at 23:59:59 IST, which is 18:29:59 UTC', () => {
  assert.equal(endOfDeliveryDay('2026-11-22').toISOString(), '2026-11-22T18:29:59.000Z');
});

test('works across month and year ends', () => {
  assert.equal(endOfDeliveryDay('2026-12-31').toISOString(), '2026-12-31T18:29:59.000Z');
  assert.equal(endOfDeliveryDay('2028-02-29').toISOString(), '2028-02-29T18:29:59.000Z');
});

test('accepts only real dates in YYYY-MM-DD', () => {
  assert.ok(isCalendarDate('2026-11-22'));
  assert.ok(isCalendarDate('2028-02-29'));
  for (const bad of ['2026-02-30', '2026-13-01', '22-11-2026', '2026-11-22T00:00:00Z', '', null, 20261122]) {
    assert.equal(isCalendarDate(bad), false, String(bad));
  }
});
