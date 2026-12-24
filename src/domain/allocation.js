// Decides how much to take from each batch. No database access here.
// `batches` must already be filtered (product, grade, expiry) and sorted by expiry.
function planAllocation(batches, requestedGrams) {
  const picks = [];
  let needed = requestedGrams;

  for (const batch of batches) {
    if (needed === 0) break;
    const grams = Math.min(batch.remainingGrams, needed);
    if (grams <= 0) continue;
    picks.push({ batch, grams });
    needed -= grams;
  }

  return { picks, shortfallGrams: needed };
}

module.exports = { planAllocation };
