/* ==========================================================================
   EcoWaste Uganda — Seed Script
   Populates MongoDB with a demo-ready dataset: one admin, sample residents,
   drivers assigned across the five KCCA divisions, and a spread of bookings
   and Mobile Money transactions so the dashboards aren't empty on first run.

   Run:  npm run seed
   ========================================================================== */

require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { User, Driver, Pickup, MomoTransaction } = require('./models');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/ecowaste_uganda';

const sampleResidents = [
  { name: 'Grace Nakato', username: 'gnakato', email: 'gnakato@example.com', phone: '+256772345001', zone: 'Kampala Central' },
  { name: 'Brian Okello', username: 'bokello', email: 'bokello@example.com', phone: '+256772345002', zone: 'Nakawa' },
  { name: 'Aisha Namutebi', username: 'anamutebi', email: 'anamutebi@example.com', phone: '+256702345003', zone: 'Kawempe' },
  { name: 'David Mugisha', username: 'dmugisha', email: 'dmugisha@example.com', phone: '+256772345004', zone: 'Makindye' },
  { name: 'Patricia Achieng', username: 'pachieng', email: 'pachieng@example.com', phone: '+256752345005', zone: 'Rubaga' },
];

const sampleDrivers = [
  { name: 'John Ssemwogerere', username: 'jssemwogerere', email: 'jssemwogerere@example.com', phone: '+256772345101', truck: 'Truck A-1 (General Waste)', status: 'On Duty', zone: 'Kampala Central', licenseNumber: 'NEMA-UG-001' },
  { name: 'Sarah Namuli', username: 'snamuli', email: 'snamuli@example.com', phone: '+256772345102', truck: 'Truck B-2 (Recyclables)', status: 'On Duty', zone: 'Nakawa', licenseNumber: 'NEMA-UG-002' },
  { name: 'Michael Byaruhanga', username: 'mbyaruhanga', email: 'mbyaruhanga@example.com', phone: '+256702345103', truck: 'Truck C-3 (Hazmat/E-Waste)', status: 'On Break', zone: 'Kawempe', licenseNumber: 'NEMA-UG-003' },
  { name: 'Esther Nabirye', username: 'enabirye', email: 'enabirye@example.com', phone: '+256772345104', truck: 'Truck D-4 (General Waste)', status: 'Offline', zone: 'Makindye', licenseNumber: 'NEMA-UG-004' },
  { name: 'Robert Kato', username: 'rkato', email: 'rkato@example.com', phone: '+256752345105', truck: 'Truck E-5 (Bulky/Construction)', status: 'On Duty', zone: 'Rubaga', licenseNumber: 'NEMA-UG-005' },
];

const categories = ['General Household Waste', 'Organic / Market Waste', 'PET Plastics & Recyclables', 'E-Waste / Hazardous', 'Bulky & Construction Debris'];
const prices = { 'General Household Waste': 15000, 'Organic / Market Waste': 10000, 'PET Plastics & Recyclables': 200, 'E-Waste / Hazardous': 45000, 'Bulky & Construction Debris': 60000 };
const statuses = ['Pending', 'Assigned', 'InProgress', 'Completed', 'Completed', 'Completed'];

function randomFrom(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function daysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return d; }

async function seed() {
  await mongoose.connect(MONGO_URI);
  console.log('✔ Connected to MongoDB for seeding');

  await Promise.all([User.deleteMany({}), Driver.deleteMany({}), Pickup.deleteMany({}), MomoTransaction.deleteMany({})]);
  console.log('✔ Cleared existing collections');

  const adminHash = await bcrypt.hash('admin123', 10);
  const admin = await User.create({ name: 'EcoWaste Admin', username: 'admin', email: 'admin@ecowaste.ug', password: adminHash, role: 'admin', phone: '+256770000000' });

  const residentDocs = [];
  for (const r of sampleResidents) {
    const hash = await bcrypt.hash('resident123', 10);
    const doc = await User.create({ name: r.name, username: r.username, email: r.email, password: hash, role: 'user', phone: r.phone, zone: r.zone });
    residentDocs.push(doc);
  }

  const driverDocs = [];
  for (const d of sampleDrivers) {
    const hash = await bcrypt.hash('driver123', 10);
    const userDoc = await User.create({ name: d.name, username: d.username, email: d.email, password: hash, role: 'driver', phone: d.phone, zone: null });
    const driverProfile = await Driver.create({ userId: userDoc._id, status: d.status, truck: d.truck, zone: d.zone, licenseNumber: d.licenseNumber });
    driverDocs.push({ user: userDoc, profile: driverProfile, zone: d.zone });
  }

  console.log(`✔ Created 1 admin, ${residentDocs.length} residents, ${driverDocs.length} drivers`);

  // ---- Sample bookings spread over the last 14 days ----
  let created = 0;
  for (let i = 0; i < 28; i++) {
    const resident = randomFrom(residentDocs);
    const category = randomFrom(categories);
    const weight = Math.round(5 + Math.random() * 25);
    const status = randomFrom(statuses);
    const zone = resident.zone;
    const matchingDriver = driverDocs.find(d => d.zone === zone) || randomFrom(driverDocs);
    const isIncentive = category === 'PET Plastics & Recyclables';
    const priceUGX = isIncentive ? prices[category] * Math.max(weight, 5) : prices[category];

    await Pickup.create({
      userId: resident._id,
      driverId: status === 'Pending' ? null : matchingDriver.user._id,
      serviceType: category,
      weightKg: weight,
      zone,
      address: `Plot ${10 + i}, ${zone} Road, Kampala`,
      pickupDate: daysAgo(Math.floor(Math.random() * 10)),
      permitNumber: category === 'E-Waste / Hazardous' ? `NEMA-UG-${1000 + i}` : undefined,
      priceUGX,
      paymentMethod: isIncentive ? 'Incentive Payout' : randomFrom(['MTN Mobile Money', 'Airtel Money']),
      paymentStatus: isIncentive ? (status === 'Completed' ? 'Incentive Paid' : 'Incentive Pending') : (status === 'Pending' ? 'Pending' : 'Paid'),
      status,
      createdAt: daysAgo(Math.floor(Math.random() * 10)),
    });
    created++;
  }
  console.log(`✔ Created ${created} sample pickups`);

  // ---- Sample Mobile Money transaction log ----
  let txns = 0;
  for (let i = 0; i < 16; i++) {
    const resident = randomFrom(residentDocs);
    const network = randomFrom(['MTN Mobile Money', 'Airtel Money']);
    await MomoTransaction.create({
      reference: `EW-${network === 'MTN Mobile Money' ? 'MTN' : 'ATL'}-${Date.now()}-${i}`,
      userId: resident._id,
      network,
      phone: resident.phone,
      amount: randomFrom([10000, 15000, 20000, 45000, 60000]),
      purpose: randomFrom(categories),
      status: randomFrom(['SUCCESSFUL', 'SUCCESSFUL', 'SUCCESSFUL', 'FAILED']),
      createdAt: daysAgo(Math.floor(Math.random() * 14)),
    });
    txns++;
  }
  console.log(`✔ Created ${txns} sample Mobile Money transactions`);

  console.log('\n────────────────────────────────────────────');
  console.log(' EcoWaste Uganda — demo accounts');
  console.log('────────────────────────────────────────────');
  console.log(' Admin:     admin / admin123');
  console.log(' Resident:  gnakato / resident123  (any sample username works)');
  console.log(' Driver:    jssemwogerere / driver123');
  console.log('────────────────────────────────────────────\n');

  await mongoose.disconnect();
  console.log('✔ Seeding complete.');
}

seed().catch((err) => { console.error('✘ Seeding failed:', err); process.exit(1); });
