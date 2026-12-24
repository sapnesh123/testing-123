const config = require('./src/config');
const app = require('./src/app');
const { connect } = require('./src/db');
const { releaseExpiredOrders } = require('./src/controllers/orderController');

// Runs now, and again 5 seconds after each run is finished.
async function releaseJob() {
  try {
    await releaseExpiredOrders();
  } catch (err) {
    console.error('Release job failed:', err);
  }
  setTimeout(releaseJob, 5000);
}

async function start() {
  await connect(config.mongoUri);
  releaseJob();
  app.listen(config.port, (err) => {
    if (err) throw err;
    console.log(`API running on http://localhost:${config.port}`);
  });
}

start().catch((err) => {
  console.error('Could not start:', err.message);
  process.exit(1);
});
