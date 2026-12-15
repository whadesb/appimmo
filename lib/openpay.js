// Intégration openpay (paiement en stablecoins EURC / USDC) pour UAP Immo.
// Toutes les fonctions de ce fichier tournent côté serveur uniquement :
// la clé d'API et le secret de webhook ne doivent jamais arriver dans le navigateur.

const crypto = require('crypto');
const axios = require('axios');

const OPENPAY_URL = (process.env.OPENPAY_URL || 'https://pay.eca-n.com').replace(/\/+$/, '');

// Prix du pack de diffusion, en centimes d'euro. Jamais lu depuis le formulaire.
const PRIX_PACK_CENTIMES = 50000; // 500,00 €

const JETONS = {
  EURC: { adresse: process.env.OPENPAY_EURC, devise: 'EUR' },
  USDC: { adresse: process.env.OPENPAY_USDC, devise: 'USD' },
}; // 6 décimales tous les deux

function estConfigure() {
  return Boolean(process.env.OPENPAY_API_KEY && process.env.OPENPAY_WEBHOOK_SECRET &&
    process.env.OPENPAY_MERCHANT_ID && process.env.OPENPAY_EURC);
}

// ---------------------------------------------------------------------------
// Taux euro/dollar de la BCE : relu au plus une fois par heure, refusé au-delà de 6 jours.
// ---------------------------------------------------------------------------
const BCE = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
let taux = null;        // { date: '2026-12-01', usd: '1.0907' }
let prochainEssai = 0;

function estFrais(t) {
  const jours = (Date.now() - Date.parse(`${t.date}T00:00:00Z`)) / 86400000;
  return jours >= 0 && jours < 7;
}

async function tauxUsd() {
  if (!process.env.OPENPAY_USDC) return null;
  if (Date.now() >= prochainEssai) {
    try {
      const r = await axios.get(BCE, { timeout: 5000, responseType: 'text', transformResponse: (x) => x });
      const xml = typeof r.data === 'string' ? r.data : '';
      const date = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
      const usd = /currency=['"]USD['"]\s+rate=['"](\d{1,8}(?:\.\d{1,10})?)['"]/.exec(xml)?.[1];
      if (!date || !usd || !(Number(usd) > 0)) throw new Error('fichier BCE illisible');
      taux = { date, usd };
      prochainEssai = Date.now() + 3600000; // 1 h
    } catch (e) {
      console.error('openpay · taux BCE :', e.message);
      prochainEssai = Date.now() + 300000;  // nouvel essai dans 5 min
    }
  }
  return taux && estFrais(taux) ? taux.usd : null; // null : pas d'USDC pour l'instant
}

// Centimes d'euro -> plus petite unité du jeton, en entiers (BigInt), jamais en flottant.
// EURC : 500,00 € -> "500000000". USDC au taux 1.0907 : 500,00 € -> "545350000".
// Arrondi au supérieur : UAP ne reçoit jamais moins que son prix.
function montantJeton(centimes, devise, usd) {
  const base = BigInt(centimes) * 10000n;
  if (devise === 'EUR') return base.toString();
  const [entier, fraction = ''] = String(usd).split('.');
  const num = BigInt(entier + fraction);
  const den = 10n ** BigInt(fraction.length);
  return ((base * num + den - 1n) / den).toString();
}

// "545350000" -> "545,35" (affichage seulement)
function formaterJeton(unites, locale = 'fr') {
  const s = String(unites).padStart(7, '0');
  const entier = s.slice(0, -6).replace(/^0+(?=\d)/, '');
  const fraction = s.slice(-6).replace(/0+$/, '').padEnd(2, '0');
  return `${entier}${locale === 'en' ? '.' : ','}${fraction}`;
}

// ---------------------------------------------------------------------------
// API openpay
// ---------------------------------------------------------------------------
function enTetes() {
  return { Authorization: `Bearer ${process.env.OPENPAY_API_KEY}` };
}

async function creerCommandeOpenpay({ cleIdempotence, adresseJeton, montant }) {
  const r = await axios.post(`${OPENPAY_URL}/v1/orders`,
    { token: adresseJeton, amountExpected: montant },
    {
      headers: { ...enTetes(), 'Content-Type': 'application/json', 'Idempotency-Key': cleIdempotence },
      timeout: 15000,
      validateStatus: () => true,
    });
  if (r.status < 200 || r.status >= 300 || !r.data?.order?.orderId) {
    throw new Error(`openpay ${r.status} ${JSON.stringify(r.data).slice(0, 500)}`);
  }
  return r.data.order;
}

async function lireCommandeOpenpay(orderId) {
  if (!/^0x[0-9a-fA-F]{1,128}$/.test(String(orderId))) throw new Error('orderId openpay invalide');
  const r = await axios.get(`${OPENPAY_URL}/v1/orders/${orderId}`, {
    headers: enTetes(), timeout: 8000, validateStatus: () => true,
  });
  if (r.status < 200 || r.status >= 300 || !r.data?.order) throw new Error(`openpay ${r.status}`);
  return r.data.order;
}

function urlPaiement(orderId, lang) {
  return `${OPENPAY_URL}/pay/${orderId}?lang=${lang === 'en' ? 'en' : 'fr'}`;
}

// ---------------------------------------------------------------------------
// Signature des notifications : HMAC-SHA256 sur `${t}.` + corps brut.
// ---------------------------------------------------------------------------
function verifierSignature(corpsBrut, entete, secret, maintenantS = Date.now() / 1000) {
  const m = /^t=(\d{1,15}),v1=([0-9a-f]{64})$/.exec(entete || '');
  if (!m || !secret) return false;
  const t = Number(m[1]);
  if (Math.abs(maintenantS - t) > 300) return false; // plus de 5 min : rejeu refusé
  const attendu = crypto.createHmac('sha256', secret).update(`${t}.`).update(corpsBrut).digest();
  return crypto.timingSafeEqual(attendu, Buffer.from(m[2], 'hex')); // temps constant
}

module.exports = {
  OPENPAY_URL,
  PRIX_PACK_CENTIMES,
  JETONS,
  estConfigure,
  tauxUsd,
  montantJeton,
  formaterJeton,
  creerCommandeOpenpay,
  lireCommandeOpenpay,
  urlPaiement,
  verifierSignature,
};
