const crypto = require('node:crypto');
const { paymentMode, paymentAccountPhone, mtn, airtel } = require('../config');

const NETWORKS = ['MTN Mobile Money', 'Airtel Money'];

function createReference(network) {
  const code = network === 'MTN Mobile Money' ? 'MTN' : 'ATL';
  return `EW-${code}-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function hasCredentials(network) {
  return network === 'MTN Mobile Money'
    ? Boolean(mtn.subscriptionKey && mtn.apiUser && mtn.apiKey)
    : Boolean(airtel.clientId && airtel.clientSecret);
}

function assertLiveConfiguration(network) {
  if (paymentMode !== 'live') return;
  if (!paymentAccountPhone) throw new Error('PAYMENT_ACCOUNT_PHONE must be set to the registered merchant wallet number.');
  if (!hasCredentials(network)) throw new Error(`${network} live payment credentials are incomplete.`);
}

async function requestPayment({ reference, amount, phone, network }) {
  assertLiveConfiguration(network);
  if (paymentMode !== 'live') {
    return { mode: 'simulation', providerReference: reference };
  }

  const providerReference = crypto.randomUUID();

  if (network === 'MTN Mobile Money') {
    const tokenResponse = await fetch(`${mtn.baseUrl}/collection/token/`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${mtn.apiUser}:${mtn.apiKey}`).toString('base64')}`,
        'Ocp-Apim-Subscription-Key': mtn.subscriptionKey
      }
    });
    if (!tokenResponse.ok) throw new Error(`MTN authentication failed (${tokenResponse.status}).`);
    const token = (await tokenResponse.json()).access_token;
    const response = await fetch(`${mtn.baseUrl}/collection/v1_0/requesttopay`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Reference-Id': providerReference,
        'X-Target-Environment': mtn.targetEnvironment,
        'Ocp-Apim-Subscription-Key': mtn.subscriptionKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ amount: String(amount), currency: 'UGX', externalId: reference, payer: { partyIdType: 'MSISDN', partyId: phone }, payerMessage: 'EcoWaste pickup', payeeNote: 'EcoWaste Uganda' })
    });
    if (!response.ok) throw new Error(`MTN payment request failed (${response.status}).`);
    return { mode: 'live', providerReference };
  }

  const tokenResponse = await fetch(`${airtel.baseUrl}/auth/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: airtel.clientId, client_secret: airtel.clientSecret, grant_type: 'client_credentials' })
  });
  if (!tokenResponse.ok) throw new Error(`Airtel authentication failed (${tokenResponse.status}).`);
  const token = (await tokenResponse.json()).access_token;
  const response = await fetch(`${airtel.baseUrl}/merchant/v1/payments/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Country': airtel.country, 'X-Currency': airtel.currency },
    body: JSON.stringify({ reference, subscriber: { country: airtel.country, currency: airtel.currency, msisdn: phone.replace(/^\+?256/, '') }, transaction: { amount, country: airtel.country, currency: airtel.currency, id: reference } })
  });
  if (!response.ok) throw new Error(`Airtel payment request failed (${response.status}).`);
  return { mode: 'live', providerReference };
}

async function checkPayment({ providerReference, network }) {
  assertLiveConfiguration(network);
  if (paymentMode !== 'live') return null;
  if (!providerReference) return null;
  if (network === 'MTN Mobile Money') {
    const tokenResponse = await fetch(`${mtn.baseUrl}/collection/token/`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${mtn.apiUser}:${mtn.apiKey}`).toString('base64')}`,
        'Ocp-Apim-Subscription-Key': mtn.subscriptionKey
      }
    });
    if (!tokenResponse.ok) throw new Error(`MTN authentication failed (${tokenResponse.status}).`);
    const token = (await tokenResponse.json()).access_token;
    const response = await fetch(`${mtn.baseUrl}/collection/v1_0/requesttopay/${providerReference}`, { headers: { Authorization: `Bearer ${token}`, 'X-Target-Environment': mtn.targetEnvironment, 'Ocp-Apim-Subscription-Key': mtn.subscriptionKey } });
    if (!response.ok) throw new Error(`MTN status request failed (${response.status}).`);
    const body = await response.json();
    return body.status === 'SUCCESSFUL' ? 'SUCCESSFUL' : ['FAILED', 'REJECTED', 'EXPIRED'].includes(body.status) ? 'FAILED' : 'PENDING';
  }
  return null;
}

module.exports = { NETWORKS, createReference, requestPayment, checkPayment };
