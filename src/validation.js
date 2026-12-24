const mongoose = require('mongoose');
const config = require('./config');
const { invalidInput } = require('./errors');
const { isCalendarDate } = require('./domain/deliveryDate');

const MAX_GRAMS = 1_000_000_000; // 1000 tonnes, protects against typos
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const ISO_WITH_ZONE = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function parseStockFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw invalidInput('A JSON object is required');
  }
  const { product, grade, grams } = body;
  if (typeof product !== 'string' || !Object.hasOwn(config.products, product)) {
    throw invalidInput(`product must be one of: ${Object.keys(config.products).join(', ')}`);
  }
  if (!config.grades.includes(grade)) {
    throw invalidInput(`grade must be one of: ${config.grades.join(', ')}`);
  }
  if (!Number.isInteger(grams) || grams <= 0 || grams > MAX_GRAMS) {
    throw invalidInput(`grams must be a whole number between 1 and ${MAX_GRAMS}`);
  }
  return { product, grade, grams };
}

function parseBatch(body) {
  const fields = parseStockFields(body);

  // Without a timezone the same string means different times on different servers.
  const match = typeof body.harvestedAt === 'string' && ISO_WITH_ZONE.exec(body.harvestedAt);
  const harvestedAt = new Date(body.harvestedAt);
  if (!match || !isCalendarDate(match[1]) || Number.isNaN(harvestedAt.getTime())) {
    throw invalidInput('harvestedAt must be an ISO timestamp with a timezone');
  }
  if (harvestedAt.getTime() > Date.now() + CLOCK_SKEW_MS) {
    throw invalidInput('harvestedAt cannot be in the future');
  }
  return { ...fields, harvestedAt };
}

function parseOrder(req) {
  const distributorId = requiredHeader(req, 'X-Distributor-Id');
  const idempotencyKey = requiredHeader(req, 'Idempotency-Key');
  const fields = parseStockFields(req.body);
  const { deliveryDate, allowPartial = false } = req.body;

  if (!isCalendarDate(deliveryDate)) {
    throw invalidInput('deliveryDate must be a real date in YYYY-MM-DD format');
  }
  if (typeof allowPartial !== 'boolean') {
    throw invalidInput('allowPartial must be true or false');
  }
  return { distributorId, idempotencyKey, ...fields, deliveryDate, allowPartial };
}

function parseOrderId(id) {
  if (!mongoose.isObjectIdOrHexString(id)) throw invalidInput('Invalid order id');
  return id;
}

function requiredHeader(req, name) {
  const value = (req.get(name) || '').trim();
  if (!value || value.length > 255) {
    throw invalidInput(`${name} header is required (max 255 characters)`);
  }
  return value;
}

module.exports = { parseBatch, parseOrder, parseOrderId };
