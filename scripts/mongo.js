// Local MongoDB replica set for machines without Docker. Data is kept in .data/mongo.
const fs = require('node:fs');
const path = require('node:path');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

async function main() {
  const dbPath = path.join(__dirname, '..', '.data', 'mongo');
  fs.mkdirSync(dbPath, { recursive: true });

  const replSet = await MongoMemoryReplSet.create({
    replSet: { name: 'rs0', count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ port: 27018, dbPath, storageEngine: 'wiredTiger' }],
  });
  console.log('MongoDB ready: mongodb://127.0.0.1:27018/?replicaSet=rs0  (Ctrl+C to stop)');

  const stop = async () => {
    await replSet.stop({ doCleanup: false });
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
