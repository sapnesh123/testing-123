const test = require('node:test');
const assert = require('node:assert/strict');
const { planAllocation } = require('../src/domain/allocation');

const batches = [
  { _id: 'first', remainingGrams: 10000 },
  { _id: 'second', remainingGrams: 5000 },
  { _id: 'third', remainingGrams: 8000 },
];
const summary = ({ picks }) => picks.map((p) => [p.batch._id, p.grams]);

test('uses only the first batch when it is enough', () => {
  const plan = planAllocation(batches, 10000);
  assert.deepEqual(summary(plan), [['first', 10000]]);
  assert.equal(plan.shortfallGrams, 0);
});

test('splits across batches in the given order', () => {
  const plan = planAllocation(batches, 12500);
  assert.deepEqual(summary(plan), [['first', 10000], ['second', 2500]]);
  assert.equal(plan.shortfallGrams, 0);
});

test('reports what is missing', () => {
  const plan = planAllocation(batches, 25000);
  assert.deepEqual(summary(plan), [['first', 10000], ['second', 5000], ['third', 8000]]);
  assert.equal(plan.shortfallGrams, 2000);
});

test('no stock', () => {
  assert.deepEqual(planAllocation([], 100), { picks: [], shortfallGrams: 100 });
});
