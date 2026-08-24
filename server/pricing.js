const { WASTE_CATEGORIES } = require('../models');

const CATEGORY_PRICING = {
  'General Household Waste': { priceUGX: 15000, extraPerKg: 500, kind: 'charge', requiresPermit: false },
  'Organic / Market Waste': { priceUGX: 10000, extraPerKg: 250, kind: 'charge', requiresPermit: false },
  'PET Plastics & Recyclables': { priceUGX: 200, extraPerKg: 0, kind: 'incentive', requiresPermit: false },
  'E-Waste / Hazardous': { priceUGX: 45000, extraPerKg: 1500, kind: 'charge', requiresPermit: true },
  'Bulky & Construction Debris': { priceUGX: 60000, extraPerKg: 0, kind: 'charge', requiresPermit: false }
};

function computePrice(serviceType, weightKg) {
  const category = CATEGORY_PRICING[serviceType];
  if (!category || !WASTE_CATEGORIES.includes(serviceType)) return 0;
  const weight = Math.max(Number(weightKg) || 0, 0);
  if (category.kind === 'incentive') return Math.round(category.priceUGX * Math.max(weight, 5));
  const includedKg = serviceType === 'Organic / Market Waste' ? 30 : 20;
  return Math.round(category.priceUGX + Math.max(0, weight - includedKg) * category.extraPerKg);
}

module.exports = { CATEGORY_PRICING, computePrice };
