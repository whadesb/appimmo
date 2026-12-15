// Routes openpay : création de la commande, notification signée, activation du pack,
// et tâche de rattrapage. Monté depuis server.js via require('./routes/openpay')(deps).

const express = require('express');
const mongoose = require('mongoose');
const Order = require('../models/Order');
const Property = require('../models/Property');
const OpenpayEvent = require('../models/OpenpayEvent');
const op = require('../lib/openpay');

const SEPT_JOURS_MS = 7 * 24 * 60 * 60 * 1000;
const QUATRE_VINGT_DIX_JOURS_MS = 90 * 24 * 60 * 60 * 1000;

const COMPANY_DETAILS = {
  name: 'UAP Immo',
  address: ['123 Rue de la Liberté', '75000 Paris'], // 👈 mêmes valeurs que les autres factures
  siret: '123 456 789 00012',
  tva: 'FR12345678901',
};

module.exports = function openpayRoutes({ isAuthenticatedJson, sendAdminNewOrder, sendInvoiceByEmail }) {

  // -------------------------------------------------------------------------
  // Activation : GET /v1/orders/<id> est la source de vérité, jamais le webhook seul.
  // Renvoie l'Order UAP si elle vient de passer à "paid", sinon null.
  // -------------------------------------------------------------------------
  async function activerSiPaye(openpayOrderId) {
    const commande = await op.lireCommandeOpenpay(openpayOrderId);

    if (commande.merchantId && process.env.OPENPAY_MERCHANT_ID &&
        String(commande.merchantId).toLowerCase() !== String(process.env.OPENPAY_MERCHANT_ID).toLowerCase()) {
      throw new Error(`openpay : commande ${openpayOrderId} d'un autre marchand`);
    }

    // Payé en entier ? On compare le montant REÇU au montant attendu, en BigInt.
    if (BigInt(commande.creditedAmount || '0') < BigInt(commande.amountExpected)) return null; // partiel : on attend

    const order = await Order.findOneAndUpdate(
      { 'openpayOrders.orderId': openpayOrderId, status: 'pending' },
      {
        status: 'paid',
        paidAt: new Date(),
        paymentMethod: 'Stablecoin',
        openpayPaidOrderId: openpayOrderId,
        expiryDate: new Date(Date.now() + QUATRE_VINGT_DIX_JOURS_MS),
      },
      { new: true }
    ).populate('userId');

    if (!order) return null; // déjà active (ou inconnue) : sans effet

    const ligne = order.openpayOrders.find((o) => o.orderId === openpayOrderId);
    console.log(`💰 Paiement ${ligne?.jeton || 'stablecoin'} confirmé pour la commande ${order.orderId}`);
    return order;
  }

  // Les e-mails partent après la réponse au webhook (délai openpay : 10 s).
  function envoyerMailsPaiement(order) {
    setImmediate(async () => {
      const user = order.userId;
      if (!user || !user.email) return;
      const ligne = order.openpayOrders.find((o) => o.orderId === order.openpayPaidOrderId);
      try {
        await sendInvoiceByEmail(
          user.email,
          `${user.firstName} ${user.lastName}`,
          order.orderId,
          order.openpayPaidOrderId,
          ligne ? ligne.jeton : 'STABLECOIN',
          String(order.amount),
          'EUR',
          { userId: user._id.toString(), firstName: user.firstName, lastName: user.lastName },
          COMPANY_DETAILS,
          { product: `Pack de diffusion publicitaire (${ligne ? ligne.jeton : 'stablecoin'})`, duration: '90 jours' },
          'Stablecoin'
        );
      } catch (e) {
        console.error('⚠️ Erreur envoi email facture openpay :', e.message);
      }
      try {
        await sendAdminNewOrder(user, order, `Stablecoin ${ligne ? ligne.jeton : ''} (payé)`);
      } catch (e) {
        console.warn('⚠️ Erreur mail admin openpay :', e.message);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Notification openpay. Corps BRUT : à monter AVANT express.json().
  // -------------------------------------------------------------------------
  const webhook = express.Router();
  webhook.post('/webhooks/openpay', express.raw({ type: 'application/json', limit: '64kb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) ||
        !op.verifierSignature(req.body, req.get('openpay-signature'), process.env.OPENPAY_WEBHOOK_SECRET)) {
      return res.status(401).end();
    }

    let evt;
    try { evt = JSON.parse(req.body.toString('utf8')); } catch { return res.status(400).end(); }
    if (!evt || typeof evt.event !== 'string' || typeof evt.eventId !== 'string') return res.status(400).end();
    if (String(evt.merchantId).toLowerCase() !== String(process.env.OPENPAY_MERCHANT_ID).toLowerCase()) {
      return res.status(400).end();
    }

    // Déduplication sur (event, eventId) lus dans le CORPS.
    try {
      await OpenpayEvent.create({ event: evt.event, eventId: evt.eventId, orderId: evt.orderId });
    } catch (e) {
      if (e && e.code === 11000) return res.status(200).end(); // déjà traité
      console.error('webhook openpay (déduplication)', e);
      return res.status(500).end(); // openpay réessaiera
    }

    try {
      // order.credited active le pack. order.settled n'active jamais rien (comptabilité).
      if (evt.event === 'order.credited') {
        const order = await activerSiPaye(evt.orderId);
        if (order) envoyerMailsPaiement(order);
      } else if (evt.event === 'order.settled') {
        console.log(`🏦 openpay : fonds de ${evt.orderId} arrivés en trésorerie`);
      }
      return res.status(200).end();
    } catch (e) {
      console.error('webhook openpay', e);
      // On libère la déduplication pour que la nouvelle tentative d'openpay soit traitée.
      await OpenpayEvent.deleteOne({ event: evt.event, eventId: evt.eventId }).catch(() => {});
      return res.status(500).end(); // openpay réessaiera
    }
  });

  // -------------------------------------------------------------------------
  // Création de la commande (appelée par la page de paiement, en JSON).
  // -------------------------------------------------------------------------
  const app = express.Router();
  app.post('/process-openpay-payment', isAuthenticatedJson, async (req, res) => {
    try {
      if (!op.estConfigure()) {
        return res.status(503).json({ success: false, message: 'Paiement en stablecoins indisponible.' });
      }

      // 1. Le jeton choisi. Pas de taux frais : pas d'USDC, plutôt qu'un faux prix.
      const nomJeton = String(req.body.jeton || '');
      const jeton = Object.prototype.hasOwnProperty.call(op.JETONS, nomJeton) ? op.JETONS[nomJeton] : null;
      if (!jeton || !jeton.adresse) return res.status(400).json({ success: false, message: 'Jeton inconnu.' });
      const usd = jeton.devise === 'USD' ? await op.tauxUsd() : null;
      if (jeton.devise === 'USD' && !usd) {
        return res.status(503).json({ success: false, message: 'USDC momentanément indisponible, choisissez EURC.' });
      }

      // 2. L'annonce doit appartenir au client.
      const { propertyId } = req.body;
      if (!mongoose.Types.ObjectId.isValid(propertyId)) {
        return res.status(400).json({ success: false, message: 'Annonce invalide.' });
      }
      const property = await Property.findById(propertyId);
      if (!property) return res.status(404).json({ success: false, message: 'Annonce introuvable.' });
      if (property.userId && String(property.userId) !== String(req.user._id)) {
        return res.status(403).json({ success: false, message: 'Annonce non autorisée.' });
      }

      // 3. L'achat UAP : on réutilise un achat en attente, on refuse si déjà payé.
      const actif = await Order.findOne({
        userId: req.user._id,
        propertyId,
        status: { $in: ['pending', 'paid'] },
        expiryDate: { $gt: new Date() },
      });
      if (actif && actif.status === 'paid') {
        return res.status(400).json({ success: false, message: 'Vous avez déjà une commande active pour cette annonce.' });
      }
      let order = actif;
      let nouvelAchat = false;
      if (!order) {
        order = new Order({
          userId: req.user._id,
          propertyId,
          amount: op.PRIX_PACK_CENTIMES / 100, // prix fixé côté serveur
          currency: 'EUR',
          status: 'pending',
          expiryDate: new Date(Date.now() + QUATRE_VINGT_DIX_JOURS_MS),
        });
        await order.save();
        nouvelAchat = true;
      }

      // 4. Montant dans le jeton choisi, en BigInt, arrondi au supérieur.
      const centimes = Math.round(Number(order.amount) * 100);
      const montant = op.montantJeton(centimes, jeton.devise, usd);

      // Paiement en cours, même jeton et même montant, page encore valide : on le reprend.
      const enCours = (order.openpayOrders || []).find((o) =>
        o.jeton === nomJeton && o.amountExpected === montant && o.expiresAtMs && o.expiresAtMs > Date.now() + 60000);
      if (enCours) {
        return res.json({ success: true, payUrl: op.urlPaiement(enCours.orderId, req.body.lang) });
      }

      // 5. La commande openpay. Un rejeu renvoie la même commande.
      const commande = await op.creerCommandeOpenpay({
        cleIdempotence: `uap-achat-${order._id}-${nomJeton}-${montant}`,
        adresseJeton: jeton.adresse,
        montant,
      });

      // 6. Lien entre l'achat UAP et la commande openpay.
      await Order.updateOne(
        { _id: order._id, 'openpayOrders.orderId': { $ne: commande.orderId } },
        { $push: { openpayOrders: {
          orderId: commande.orderId,
          jeton: nomJeton,
          amountExpected: String(commande.amountExpected),
          tauxUsd: usd || undefined,
          expiresAtMs: commande.expiresAtMs,
        } } }
      );

      if (nouvelAchat) {
        sendAdminNewOrder(req.user, order, `Stablecoin ${nomJeton} (en attente)`)
          .catch((e) => console.warn('⚠️ Mail admin openpay :', e.message));
      }

      return res.json({ success: true, payUrl: op.urlPaiement(commande.orderId, req.body.lang) });
    } catch (err) {
      console.error('❌ Erreur process-openpay-payment :', err.message);
      return res.status(502).json({ success: false, message: 'Erreur lors de la création du paiement.' });
    }
  });

  // -------------------------------------------------------------------------
  // Filet de sécurité : chaque heure, reprise des achats non activés de moins de 7 jours.
  // -------------------------------------------------------------------------
  let rattrapageEnCours = false;
  async function rattraper() {
    if (rattrapageEnCours || !op.estConfigure()) return;
    rattrapageEnCours = true;
    try {
      const depuis = new Date(Date.now() - SEPT_JOURS_MS);
      const achats = await Order.find({
        status: 'pending',
        'openpayOrders.createdAt': { $gte: depuis },
      }).limit(200);
      for (const achat of achats) {
        for (const ligne of achat.openpayOrders) {
          if (ligne.createdAt < depuis) continue;
          try {
            const order = await activerSiPaye(ligne.orderId);
            if (order) { envoyerMailsPaiement(order); break; }
          } catch (e) {
            console.warn(`openpay rattrapage ${ligne.orderId} :`, e.message);
          }
        }
      }
    } catch (e) {
      console.error('openpay rattrapage', e.message);
    } finally {
      rattrapageEnCours = false;
    }
  }

  function demarrerRattrapage() {
    setTimeout(rattraper, 60 * 1000).unref();
    setInterval(rattraper, 60 * 60 * 1000).unref();
  }

  return { webhook, app, demarrerRattrapage, activerSiPaye };
};
