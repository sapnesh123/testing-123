const mongoose = require('mongoose');

const distributorSchema = new mongoose.Schema({
  _id: String, // the value sent in X-Distributor-Id
  tier: { type: String, enum: ['SILVER', 'GOLD', 'PLATINUM'], required: true },
});

module.exports = mongoose.model('Distributor', distributorSchema);
