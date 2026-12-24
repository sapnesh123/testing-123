const mongoose = require('mongoose');

const models = [
  require('./models/Batch'),
  require('./models/Order'),
  require('./models/LedgerEntry'),
  require('./models/IdempotencyRecord'),
  require('./models/Distributor'),
];

async function connect(uri, options = {}) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, autoIndex: false, ...options });

  const hello = await mongoose.connection.db.command({ hello: 1 });
  if (!hello.setName && hello.msg !== 'isdbgrid') {
    await mongoose.disconnect();
    throw new Error('MongoDB must run as a replica set, transactions do not work without it');
  }

  // The unique indexes are part of the correctness, so wait for them before taking traffic.
  for (const model of models) {
    await model.createCollection();
    await model.createIndexes();
  }
}

// Runs `work` in a transaction. If two transactions write the same document, MongoDB
// aborts one of them and withTransaction runs `work` again from the start with fresh data.
// So `work` must not have side effects outside the database.
async function inTransaction(work) {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(() => work(session), {
      readPreference: 'primary',
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
    });
  } finally {
    await session.endSession();
  }
}

module.exports = { connect, disconnect: () => mongoose.disconnect(), inTransaction };
