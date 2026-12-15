const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema({
 orderId: {
  type: String,
  unique: true,
  required: true,
  default: () => `ORD-${Date.now()}`
},
  paypalOrderId: {
    type: String,
    unique: true,
    sparse: true
  },
  paypalCaptureId: {           
    type: String,
    index: true,
    sparse: true
  },
  btcPayInvoiceId: {
    type: String,
    unique: true,
    sparse: true
  },
  // openpay (EURC / USDC) : un achat peut avoir plusieurs commandes openpay
  // (le client change de jeton, ou relance après expiration de la page).
  // Celle qui est payée en entier active l'achat.
  openpayOrders: [{
    _id: false,
    orderId: { type: String, required: true },     // identifiant openpay (0x…)
    jeton: { type: String, enum: ['EURC', 'USDC'], required: true },
    amountExpected: { type: String, required: true }, // plus petite unité du jeton
    tauxUsd: { type: String },                     // taux BCE utilisé pour l'USDC
    expiresAtMs: { type: Number },
    createdAt: { type: Date, default: Date.now }
  }],
  openpayPaidOrderId: { type: String },
  paymentMethod: { type: String },                 // 'PayPal' | 'Bitcoin' | 'Stablecoin'
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  propertyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Property',
    required: true
  },
  amount: {
    type: Number,
    required: true
  },
 currency: {             
    type: String,
    default: 'EUR'
  },
   paidAt: {                  
    type: Date
  },
  status: {
    type: String,
    enum: ['pending', 'paid'],
    default: 'pending'
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  expiryDate: {
    type: Date,
    required: true,
    default: () => new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
  }
});

orderSchema.index({ 'openpayOrders.orderId': 1 });

module.exports = mongoose.model('Order', orderSchema);


