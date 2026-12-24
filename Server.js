const config = require('./src/config');
const app = require('./src/app');
const { connect, disconnect } = require('./src/db');
const { startReservationJob } = require('./src/reservationJob');

async function main() {
  await connect(config.mongoUri);
  const stopJob = startReservationJob();
  const server = app.listen(config.port, (err) => {
    if (err) {
      console.error('Could not start:', err.message);
      process.exit(1);
    }
    console.log(`API listening on http://localhost:${config.port}`);
  });

  const shutdown = () => {
    stopJob();
    server.close(async () => {
      await disconnect();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Could not start:', err.message);
  process.exit(1);
});
