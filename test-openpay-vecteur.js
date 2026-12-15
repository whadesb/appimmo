// Vecteur de test openpay : node test-openpay-vecteur.js
// Les lignes doivent toutes afficher true.
const { verifierSignature, montantJeton, formaterJeton } = require('./lib/openpay');

const secret = 'whsec_3f1a9c2b7e5d8a04f1c2b3a495867766';
const corps = Buffer.from('{"event":"order.credited","eventId":"0x53af498c7eb5e38f3ad5f2290ca9caa66389ab8adc9e24927fee83668c739c28:0","merchantId":"0x8d0be23baac85b1700000000000000000000000000a52ad0a6c85dbcc","orderId":"0xd3e29dc6aed1f4b2c8a09e7d5613be04a2f8c19d7e3b5a6c8d0f1e2a3b4c5d6e","token":"0x6c742D2600000000000000000000000000bae56bC","amount":"12500000000000000000","txHash":"0xf16a0180b3bac5ee97d84cbb36651dedbbe95c80f75b42aca15c0fb80ddc35a4","blockNumber":"11576636","logIndex":183,"occurredAtMs":1756281591000}');
const entete = 't=1756281600,v1=0fcc04779bc2f0ed05c2cc9ac6027bb123eba256c6c82cac6506e606d836b0a3';
const t = 1756281600;
const falsifie = Buffer.from(corps.toString().replace('12500000000000000000', '12500000000000000001'));

console.log(corps.length === 494, 'longueur 494');
console.log(verifierSignature(corps, entete, secret, t) === true, 'signature valide acceptée');
console.log(verifierSignature(falsifie, entete, secret, t) === false, 'montant modifié refusé');
console.log(verifierSignature(corps, entete, secret, t + 301) === false, 'signature trop ancienne refusée');

// Montants : centimes -> plus petite unité du jeton (6 décimales), arrondi au supérieur
console.log(montantJeton(50000, 'EUR') === '500000000', '500 € = 500 EURC');
console.log(montantJeton(4900, 'USD', '1.0907') === '53444300', '49 € au taux 1.0907 = 53,4443 USDC');
console.log(montantJeton(1, 'USD', '1.0907') === '10907', 'arrondi au supérieur');
console.log(formaterJeton('545350000') === '545,35', 'affichage 545,35');
