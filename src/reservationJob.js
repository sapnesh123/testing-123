const config = require('./config');
const { releaseExpiredOrders } = require('./services/orderService');

// Runs once at startup (to catch up after downtime) and then again after a short pause.
// The next run is scheduled only when the current one is done, so runs never overlap.
function startReservationJob() {
  let timer;
  let stopped = false;

  async function run() {
    try {
      const released = await releaseExpiredOrders();
      if (released > 0) console.log(`Released ${released} expired order(s)`);
    } catch (err) {
      console.error('Reservation job failed:', err);
    }
    if (!stopped) timer = setTimeout(run, config.sweepIntervalMs);
  }

  run();
  return function stop() {
    stopped = true;
    clearTimeout(timer);
  };
}

module.exports = { startReservationJob };
