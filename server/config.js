const path = require('node:path');
const fs = require('node:fs');

const projectRoot = path.resolve(__dirname, '..');
const envFile = process.env.ENV_FILE || (fs.existsSync(path.join(projectRoot, '.env')) ? '.env' : '.env1');
require('dotenv').config({ path: path.resolve(projectRoot, envFile), override: true });

const isProduction = process.env.NODE_ENV === 'production';
const jwtSecret = process.env.JWT_SECRET || 'ecowaste-dev-secret-change-me';
if (isProduction && jwtSecret === 'ecowaste-dev-secret-change-me') {
  throw new Error('JWT_SECRET must be configured before running in production.');
}

module.exports = {
  isProduction,
  port: Number(process.env.PORT || 5000),
  jwtSecret,
  mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/ecowaste_uganda',
  paymentMode: process.env.PAYMENT_MODE || 'simulation',
  email: {
    service: process.env.EMAIL_SERVICE || '',
    host: process.env.EMAIL_HOST || 'smtp.gmail.com',
    port: Number(process.env.EMAIL_PORT || 587),
    secure: process.env.EMAIL_SECURE === 'true',
    user: process.env.EMAIL_USER || '',
    pass: process.env.EMAIL_PASS || '',
    fromName: process.env.EMAIL_FROM_NAME || 'EcoWaste Uganda'
  },
  allowedOrigins: [...new Set([
    ...(process.env.ALLOWED_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean),
    process.env.RENDER_EXTERNAL_URL
  ].filter(Boolean))],
  paymentAccountName: process.env.PAYMENT_ACCOUNT_NAME || 'EcoWaste Uganda',
  paymentAccountPhone: process.env.PAYMENT_ACCOUNT_PHONE || '',
  mtn: {
    subscriptionKey: process.env.MTN_SUBSCRIPTION_KEY,
    apiUser: process.env.MTN_API_USER,
    apiKey: process.env.MTN_API_KEY,
    targetEnvironment: process.env.MTN_TARGET_ENVIRONMENT || 'sandbox',
    baseUrl: process.env.MTN_BASE_URL || 'https://sandbox.momodeveloper.mtn.com'
  },
  airtel: {
    clientId: process.env.AIRTEL_CLIENT_ID,
    clientSecret: process.env.AIRTEL_CLIENT_SECRET,
    country: process.env.AIRTEL_COUNTRY || 'UG',
    currency: process.env.AIRTEL_CURRENCY || 'UGX',
    baseUrl: process.env.AIRTEL_BASE_URL || 'https://openapi.airtel.africa'
  }
};
