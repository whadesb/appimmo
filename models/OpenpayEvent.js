const mongoose = require('mongoose');

// Déduplication des notifications openpay : une notification rejouée est ignorée.
// L'unicité porte sur le couple (event, eventId), pas sur eventId seul.
const openpayEventSchema = new mongoose.Schema({
  event: { type: String, required: true },
  eventId: { type: String, required: true },
  orderId: { type: String },
  receivedAt: { type: Date, default: Date.now },
});

openpayEventSchema.index({ event: 1, eventId: 1 }, { unique: true });

module.exports = mongoose.model('OpenpayEvent', openpayEventSchema);
