const mongoose = require('mongoose');

async function connect(uri) {
  await mongoose.connect(uri);
  // Wait until all indexes are ready. The unique index on the idempotency key is important.
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}

module.exports = { connect };
