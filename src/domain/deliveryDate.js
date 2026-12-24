const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;

// "2026-11-22" -> the instant 2026-11-22 23:59:59 in India.
// The offset is written explicitly so the server's own timezone never matters.
function endOfDeliveryDay(deliveryDate) {
  return new Date(`${deliveryDate}T23:59:59+05:30`);
}

function isCalendarDate(value) {
  if (typeof value !== 'string' || !DATE_FORMAT.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  // JS turns 2026-02-30 into 2 March, so check that it comes back unchanged.
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

module.exports = { endOfDeliveryDay, isCalendarDate };
