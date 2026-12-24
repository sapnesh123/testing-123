// Adds one distributor for each tier. Safe to run many times.
const config = require('../src/config');
const { connect, disconnect } = require('../src/db');
const Distributor = require('../src/models/Distributor');

const distributors = { 'dist-silver': 'SILVER', 'dist-gold': 'GOLD', 'dist-platinum': 'PLATINUM' };

async function main() {
  await connect(config.mongoUri);
  for (const [id, tier] of Object.entries(distributors)) {
    await Distributor.updateOne({ _id: id }, { $set: { tier } }, { upsert: true });
    console.log(`${id} -> ${tier}`);
  }
  await disconnect();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
