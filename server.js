/* ==========================================================================
   EcoWaste Uganda — API Server
   Express + MongoDB (Mongoose) + Socket.io, JWT auth, bcrypt password
   hashing, and a Mobile Money gateway layer for MTN MoMo / Airtel Money.

   Run:   npm install && npm run seed && npm start
   Env:   copy .env.example to .env and fill in real values before going live
   ========================================================================== */
const express = require('express');
const cors = require('cors');
const http = require('http');
const path = require('node:path');
const fs = require('node:fs');
const multer = require('multer');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const { User, Driver, Pickup, MomoTransaction, ScheduledNotification, AuditLog, KCCA_ZONES, WASTE_CATEGORIES } = require('./models');
const appConfig = (() => {
  try {
    return require('./server/config');
  } catch (error) {
    return require('./config');
  }
})();
const { port: PORT, jwtSecret: JWT_SECRET, mongoUri: MONGO_URI, allowedOrigins, isProduction } = appConfig;
const { CATEGORY_PRICING, computePrice } = require('./server/pricing');
const { authenticateToken, requireRole } = require('./server/middleware/auth');
const { sendEmail, notifyUser, notifyUsers, writeAudit } = require('./server/services/notifications');
const paymentRouter = require('./server/routes/payments');
const customerRouter = require('./server/routes/customers');
const supportRouter = require('./server/routes/support');

let databaseStatus = 'connecting';

const app = express();
const server = http.createServer(app);
const uploadDirectory = path.join(__dirname, 'uploads');
fs.mkdirSync(uploadDirectory, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDirectory),
  filename: (_req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '-');
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `${uniqueSuffix}-${safeName}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) return cb(null, true);
    cb(new Error('Only image uploads are supported.'));
  }
});

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || (!isProduction && allowedOrigins.length === 0) || allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error('Origin is not allowed by CORS.'));
  }
};
const io = new Server(server, { cors: corsOptions });

app.use(cors(corsOptions));
app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(uploadDirectory));
app.use(express.static(__dirname));
app.get('/', (_req, res) => res.redirect('/login.html'));

app.use((error, req, res, next) => {
  if (error instanceof SyntaxError && error.status === 400 && error.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Request body must contain valid JSON.' });
  }
  if (error.message === 'Origin is not allowed by CORS.') return res.status(403).json({ message: error.message });
  next(error);
});

// --------------------------------------------------------------------------
// Waste category pricing catalog (server is the source of truth for money).
// Keep in sync with assets/app.js WASTE_CATEGORIES on the frontend.
// --------------------------------------------------------------------------
async function notifyPickupUser(pickup, preference, subject, message) {
  return notifyUser(pickup.userId, preference, subject, message);
}

async function autoAssignPickup(pickup) {
  const drivers = await Driver.find({ zone: pickup.zone, status: 'On Duty' }).select('userId');
  if (!drivers.length) return pickup;
  const driverIds = drivers.map(driver => driver.userId);
  const assignedCounts = await Pickup.aggregate([
    { $match: { driverId: { $in: driverIds }, status: { $in: ['Assigned', 'InProgress'] } } },
    { $group: { _id: '$driverId', count: { $sum: 1 } } }
  ]);
  const counts = new Map(assignedCounts.map(item => [String(item._id), item.count]));
  const driverId = driverIds.sort((left, right) => (counts.get(String(left)) || 0) - (counts.get(String(right)) || 0))[0];
  pickup.driverId = driverId;
  pickup.status = 'Assigned';
  await pickup.save();
  const driver = await User.findById(driverId).select('name email notificationPreferences');
  if (driver?.email) {
    await sendEmail(driver.email, 'New EcoWaste route assigned', `You have a new ${pickup.serviceType} pickup in ${pickup.zone} scheduled for ${new Date(pickup.pickupDate).toLocaleString('en-UG')}.`);
  }
  return pickup;
}

function toClientUser(userDoc) {
  return { id: userDoc._id, name: userDoc.name, username: userDoc.username, role: userDoc.role, email: userDoc.email, phone: userDoc.phone, zone: userDoc.zone };
}

// --------------------------------------------------------------------------
// AUTH ROUTES
// --------------------------------------------------------------------------
app.post('/api/register', async (req, res) => {
  try {
    const { name, username, password, role, phone, zone, email } = req.body;
    if (!name || !username || !password || !phone || !email) return res.status(400).json({ message: 'Name, email, username, phone and password are required.' });
    if (role === 'admin') return res.status(403).json({ message: 'Admin accounts can only be created from the Admin Console.' });

    const existing = await User.findOne({ username: username.toLowerCase() });
    if (existing) return res.status(409).json({ message: 'That username is already taken.' });
    const existingEmail = await User.findOne({ email: email.toLowerCase() });
    if (existingEmail) return res.status(409).json({ message: 'That email is already registered.' });

    if (role !== 'driver' && zone && !KCCA_ZONES.includes(zone)) {
      return res.status(400).json({ message: 'Please select a valid KCCA zone.' });
    }

    const hash = await bcrypt.hash(password, 10);
    const user = await User.create({
      name, username: username.toLowerCase(), password: hash,
      email: email.toLowerCase(),
      role: role === 'driver' ? 'driver' : 'user', phone,
      zone: role === 'driver' ? null : (zone || null)
    });

    // Driver registrations get a placeholder profile; admin finishes setup
    // (zone/truck/license) from the Fleet & Drivers screen.
    if (user.role === 'driver') {
      await Driver.create({ userId: user._id, zone: zone && KCCA_ZONES.includes(zone) ? zone : KCCA_ZONES[0], status: 'Offline' });
    }

    res.status(201).json({ message: 'Account created successfully.', user: toClientUser(user) });
  } catch (err) {
    res.status(500).json({ message: 'Registration failed.', error: err.message });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const user = await User.findOne({ username: (username || '').toLowerCase() });
    if (!user) return res.status(401).json({ message: 'Invalid username or password.' });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ message: 'Invalid username or password.' });

    const token = jwt.sign({ id: user._id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: toClientUser(user) });
  } catch (err) {
    res.status(500).json({ message: 'Login failed.', error: err.message });
  }
});

// --------------------------------------------------------------------------
// REFERENCE DATA
// --------------------------------------------------------------------------
app.get('/api/zones', (req, res) => res.json(KCCA_ZONES));
app.get('/api/waste-categories', (req, res) => res.json(CATEGORY_PRICING));

app.post('/api/upload', authenticateToken, (req, res) => {
  upload.single('file')(req, res, (error) => {
    if (error) {
      const message = error.message || 'Could not upload the selected file.';
      return res.status(400).json({ message });
    }
    if (!req.file) return res.status(400).json({ message: 'Please choose an image file to upload.' });
    const url = `/uploads/${req.file.filename}`;
    res.json({ url, filename: req.file.filename, originalName: req.file.originalname, size: req.file.size, mimetype: req.file.mimetype });
  });
});

app.use('/api/momo', paymentRouter);
app.use('/api/support', supportRouter);
app.use('/api/admin/users', customerRouter);

// --------------------------------------------------------------------------
// PICKUP ROUTES (resident-facing)
// --------------------------------------------------------------------------
app.post('/api/pickup', authenticateToken, async (req, res) => {
  try {
    const { serviceType, weightKg, zone, address, pickupDate, permitNumber, paymentMethod, momoPhone, momoReference, paymentStatus } = req.body;

    if (!WASTE_CATEGORIES.includes(serviceType)) return res.status(400).json({ message: 'Invalid waste category.' });
    if (!KCCA_ZONES.includes(zone)) return res.status(400).json({ message: 'Please select a valid KCCA zone.' });

    const cat = CATEGORY_PRICING[serviceType];
    if (cat.requiresPermit && !permitNumber) return res.status(400).json({ message: 'A NEMA permit number is required for this waste category.' });

    const priceUGX = computePrice(serviceType, weightKg);

    const pickup = await Pickup.create({
      userId: req.user.id, serviceType, weightKg, zone, address,
      pickupDate, permitNumber, priceUGX,
      paymentMethod: paymentMethod || (cat.kind === 'incentive' ? 'Incentive Payout' : 'Cash'),
      paymentStatus: paymentStatus || (cat.kind === 'incentive' ? 'Incentive Pending' : 'Pending'),
      momoPhone, momoReference,
      location: { lat: (KCCA_ZONES.includes(zone) ? undefined : 0.3476), lng: undefined },
    });

    if (momoReference) await MomoTransaction.findOneAndUpdate({ reference: momoReference }, { pickupId: pickup._id });

    const assignedPickup = await autoAssignPickup(pickup);
    notifyPickupUser(assignedPickup, 'bookingConfirmation', 'EcoWaste pickup confirmed', `Your ${serviceType} pickup is confirmed for ${new Date(pickupDate).toLocaleDateString('en-UG')}. Zone: ${zone}. Address: ${address}. Status: ${assignedPickup.status}.`)
      .catch(err => console.error(`✘ Booking confirmation failed: ${err.message}`));
    if (assignedPickup.status === 'Assigned') {
      notifyPickupUser(assignedPickup, 'statusUpdates', 'EcoWaste driver assigned', `A driver has been assigned to your pickup in ${assignedPickup.zone} for ${new Date(assignedPickup.pickupDate).toLocaleDateString('en-UG')}.`)
        .catch(err => console.error(`✘ Assignment notification failed: ${err.message}`));
    }
    if (assignedPickup.paymentStatus === 'Paid') {
      notifyPickupUser(assignedPickup, 'paymentReceipts', 'EcoWaste payment receipt', `Payment received: UGX ${assignedPickup.priceUGX.toLocaleString('en-UG')} for your ${serviceType} pickup.`)
        .catch(err => console.error(`✘ Payment receipt failed: ${err.message}`));
    }

    res.status(201).json(assignedPickup);
  } catch (err) {
    res.status(500).json({ message: 'Could not create booking.', error: err.message });
  }
});

app.get('/api/pickups/user', authenticateToken, async (req, res) => {
  try {
    const pickups = await Pickup.find({ userId: req.user.id }).sort({ createdAt: -1 }).populate('driverId', 'name phone');
    res.json(pickups);
  } catch (err) {
    res.status(500).json({ message: 'Could not load your pickups.', error: err.message });
  }
});

app.get('/api/user/notification-preferences', authenticateToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('notificationPreferences');
    res.json(user.notificationPreferences || {});
  } catch (err) { res.status(500).json({ message: 'Could not load notification preferences.', error: err.message }); }
});

app.patch('/api/user/notification-preferences', authenticateToken, async (req, res) => {
  try {
    const allowed = ['bookingConfirmation', 'pickupReminders', 'statusUpdates', 'paymentReceipts', 'recyclingPayouts', 'announcements'];
    const preferences = {};
    allowed.forEach(key => { if (typeof req.body[key] === 'boolean') preferences[key] = req.body[key]; });
    const user = await User.findByIdAndUpdate(req.user.id, { notificationPreferences: preferences }, { new: true }).select('notificationPreferences');
    res.json(user.notificationPreferences);
  } catch (err) { res.status(500).json({ message: 'Could not update notification preferences.', error: err.message }); }
});

app.patch('/api/pickups/:id/rating', authenticateToken, async (req, res) => {
  try {
    const rating = Number(req.body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ message: 'Rating must be a whole number from 1 to 5.' });
    const pickup = await Pickup.findOneAndUpdate({ _id: req.params.id, userId: req.user.id, status: 'Completed' }, { rating, ratingComment: req.body.comment || '' }, { new: true });
    if (!pickup) return res.status(404).json({ message: 'Completed pickup not found.' });
    if (rating <= 2) {
      const admins = await User.find({ role: 'admin', email: { $exists: true, $ne: null } }).select('_id');
      notifyUsers(admins.map(admin => admin._id), 'Low-rated pickup alert', `Pickup ${pickup._id} received a ${rating}/5 rating. Comment: ${pickup.ratingComment || 'No comment.'}`)
        .catch(err => console.error(`✘ Rating alert failed: ${err.message}`));
    }
    res.json(pickup);
  } catch (err) { res.status(500).json({ message: 'Could not save rating.', error: err.message }); }
});

app.patch('/api/pickups/:id/reschedule', authenticateToken, async (req, res) => {
  try {
    const pickupDate = new Date(req.body.pickupDate);
    if (Number.isNaN(pickupDate.getTime()) || pickupDate <= new Date()) return res.status(400).json({ message: 'Choose a valid future pickup date.' });
    const pickup = await Pickup.findOne({ _id: req.params.id, userId: req.user.id, status: { $in: ['Pending', 'Assigned'] } });
    if (!pickup) return res.status(404).json({ message: 'Only pending or assigned pickups can be rescheduled.' });
    if (!pickup.originalPickupDate) pickup.originalPickupDate = pickup.pickupDate;
    pickup.pickupDate = pickupDate;
    pickup.reminder24SentAt = undefined;
    pickup.reminder1SentAt = undefined;
    await pickup.save();
    await writeAudit(req.user.id, 'RESCHEDULE_PICKUP', 'Pickup', pickup._id, { pickupDate });
    notifyPickupUser(pickup, 'statusUpdates', 'Pickup rescheduled', `Your EcoWaste pickup has been rescheduled to ${pickupDate.toLocaleString('en-UG')}.`).catch(() => {});
    res.json(pickup);
  } catch (err) { res.status(500).json({ message: 'Could not reschedule pickup.', error: err.message }); }
});

app.patch('/api/pickups/:id/cancel', authenticateToken, async (req, res) => {
  try {
    const pickup = await Pickup.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id, status: { $in: ['Pending', 'Assigned'] } },
      { status: 'Cancelled', cancellationReason: req.body.reason || 'Cancelled by client.' },
      { new: true }
    );
    if (!pickup) return res.status(404).json({ message: 'Only pending or assigned pickups can be cancelled.' });
    await writeAudit(req.user.id, 'CANCEL_PICKUP', 'Pickup', pickup._id, { reason: pickup.cancellationReason });
    notifyPickupUser(pickup, 'statusUpdates', 'Pickup cancelled', `Your EcoWaste pickup has been cancelled. Reason: ${pickup.cancellationReason}`).catch(() => {});
    res.json(pickup);
  } catch (err) { res.status(500).json({ message: 'Could not cancel pickup.', error: err.message }); }
});

// --------------------------------------------------------------------------
// DRIVER ROUTES
// --------------------------------------------------------------------------
app.get('/api/driver/profile', authenticateToken, requireRole('driver'), async (req, res) => {
  try {
    const profile = await Driver.findOne({ userId: req.user.id });
    if (!profile) return res.status(404).json({ message: 'Driver profile not found.' });
    res.json(profile);
  } catch (err) { res.status(500).json({ message: 'Could not load driver profile.', error: err.message }); }
});

app.patch('/api/driver/status', authenticateToken, requireRole('driver'), async (req, res) => {
  try {
    const { status } = req.body;
    if (!['On Duty', 'On Break', 'Offline'].includes(status)) return res.status(400).json({ message: 'Invalid status.' });
    const profile = await Driver.findOneAndUpdate({ userId: req.user.id }, { status }, { new: true });
    res.json(profile);
  } catch (err) { res.status(500).json({ message: 'Could not update status.', error: err.message }); }
});

app.get('/api/driver/pickups/:driverUserId', authenticateToken, requireRole('driver', 'admin'), async (req, res) => {
  try {
    const pickups = await Pickup.find({ driverId: req.params.driverUserId, status: { $in: ['Assigned', 'InProgress', 'Completed'] } })
      .sort({ pickupDate: 1 }).populate('userId', 'name phone');
    const profile = await Driver.findOne({ userId: req.params.driverUserId }).select('currentLocation');
    const origin = profile?.currentLocation?.lat && profile?.currentLocation?.lng ? profile.currentLocation : { lat: 0.33, lng: 32.59 };
    const distance = pickup => Math.hypot((pickup.location?.lat || origin.lat) - origin.lat, (pickup.location?.lng || origin.lng) - origin.lng);
    res.json(pickups.sort((a, b) => distance(a) - distance(b)));
  } catch (err) { res.status(500).json({ message: 'Could not load assigned stops.', error: err.message }); }
});

app.patch('/api/driver/pickup/:id/proof', authenticateToken, requireRole('driver', 'admin'), async (req, res) => {
  try {
    const filter = req.user.role === 'admin' ? { _id: req.params.id } : { _id: req.params.id, driverId: req.user.id };
    const pickup = await Pickup.findOneAndUpdate(filter, {
      proofOfCollection: { imageUrl: req.body.imageUrl || '', signature: req.body.signature || '', capturedAt: new Date() }
    }, { new: true });
    if (!pickup) return res.status(404).json({ message: 'Assigned pickup not found.' });
    await writeAudit(req.user.id, 'ADD_COLLECTION_PROOF', 'Pickup', pickup._id);
    res.json(pickup);
  } catch (err) { res.status(500).json({ message: 'Could not save collection proof.', error: err.message }); }
});

app.patch('/api/driver/attendance', authenticateToken, requireRole('driver'), async (req, res) => {
  try {
    if (!['Present', 'Absent', 'Late'].includes(req.body.status)) return res.status(400).json({ message: 'Invalid attendance status.' });
    const profile = await Driver.findOneAndUpdate({ userId: req.user.id }, { $push: { attendance: { date: new Date(), status: req.body.status } } }, { new: true });
    res.json({ status: req.body.status, attendance: profile.attendance });
  } catch (err) { res.status(500).json({ message: 'Could not record attendance.', error: err.message }); }
});

app.get('/api/driver/earnings', authenticateToken, requireRole('driver'), async (req, res) => {
  try {
    const completed = await Pickup.find({ driverId: req.user.id, status: 'Completed' }).select('priceUGX serviceType pickupDate');
    const total = completed.reduce((sum, pickup) => sum + Math.round((pickup.priceUGX || 0) * 0.1), 0);
    await Driver.findOneAndUpdate({ userId: req.user.id }, { earningsUGX: total });
    res.json({ earningsUGX: total, completedPickups: completed.length, pickups: completed });
  } catch (err) { res.status(500).json({ message: 'Could not load driver earnings.', error: err.message }); }
});

app.patch('/api/driver/pickup/:id/status', authenticateToken, requireRole('driver', 'admin'), async (req, res) => {
  try {
    const { status } = req.body;
    if (!['InProgress', 'Completed'].includes(status)) return res.status(400).json({ message: 'Drivers can only start or complete a stop.' });
    const pickup = await Pickup.findByIdAndUpdate(req.params.id, { status }, { new: true });
    if (!pickup) return res.status(404).json({ message: 'Pickup not found.' });

    // Recycling incentive payouts settle once the pickup is verified complete.
    if (status === 'Completed' && pickup.paymentStatus === 'Incentive Pending') {
      pickup.paymentStatus = 'Incentive Paid';
      await pickup.save();
      notifyPickupUser(pickup, 'recyclingPayouts', 'Recycling payout approved', `Your recycling pickup is complete. Your incentive payout of UGX ${pickup.priceUGX.toLocaleString('en-UG')} has been approved.`)
        .catch(err => console.error(`✘ Recycling payout notification failed: ${err.message}`));
    }
    await writeAudit(req.user.id, `DRIVER_PICKUP_${status.toUpperCase()}`, 'Pickup', pickup._id);
    notifyPickupUser(pickup, 'statusUpdates', `Pickup ${status === 'Completed' ? 'completed' : 'started'}`, `Your EcoWaste pickup status is now ${status}.`)
      .catch(err => console.error(`✘ Pickup status notification failed: ${err.message}`));
    res.json(pickup);
  } catch (err) { res.status(500).json({ message: 'Could not update pickup status.', error: err.message }); }
});

// --------------------------------------------------------------------------
// ADMIN ROUTES
// --------------------------------------------------------------------------
app.get('/api/admin/pickups', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const pickups = await Pickup.find().sort({ createdAt: -1 }).populate('userId', 'name username phone').populate('driverId', 'name');
    res.json(pickups);
  } catch (err) { res.status(500).json({ message: 'Could not load pickups.', error: err.message }); }
});

app.patch('/api/admin/pickup/:id/status', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const pickup = await Pickup.findByIdAndUpdate(req.params.id, { status: req.body.status }, { new: true });
    if (!pickup) return res.status(404).json({ message: 'Pickup not found.' });
    notifyPickupUser(pickup, 'statusUpdates', `Pickup status updated: ${pickup.status}`, `Your EcoWaste pickup status is now ${pickup.status}.`)
      .catch(err => console.error(`✘ Admin status notification failed: ${err.message}`));
    if (pickup.status === 'Completed' && pickup.paymentStatus === 'Incentive Pending') {
      pickup.paymentStatus = 'Incentive Paid';
      await pickup.save();
      notifyPickupUser(pickup, 'recyclingPayouts', 'Recycling payout approved', `Your recycling pickup is complete. Your incentive payout of UGX ${pickup.priceUGX.toLocaleString('en-UG')} has been approved.`)
        .catch(err => console.error(`✘ Recycling payout notification failed: ${err.message}`));
    }
    await writeAudit(req.user.id, 'ADMIN_UPDATE_PICKUP_STATUS', 'Pickup', pickup._id, { status: pickup.status });
    res.json(pickup);
  } catch (err) { res.status(500).json({ message: 'Could not update status.', error: err.message }); }
});

app.patch('/api/admin/pickup/:id/assign', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const pickup = await Pickup.findByIdAndUpdate(req.params.id, { driverId: req.body.driverId, status: 'Assigned' }, { new: true });
    if (!pickup) return res.status(404).json({ message: 'Pickup not found.' });
    notifyPickupUser(pickup, 'statusUpdates', 'EcoWaste driver assigned', `A driver has been assigned to your pickup in ${pickup.zone} for ${new Date(pickup.pickupDate).toLocaleDateString('en-UG')}.`)
      .catch(err => console.error(`✘ Assignment notification failed: ${err.message}`));
    const driver = await User.findById(req.body.driverId).select('email');
    if (driver?.email) sendEmail(driver.email, 'New EcoWaste route assigned', `You have been assigned a pickup in ${pickup.zone} for ${new Date(pickup.pickupDate).toLocaleString('en-UG')}.`).catch(err => console.error(`✘ Driver notification failed: ${err.message}`));
    await writeAudit(req.user.id, 'ASSIGN_DRIVER', 'Pickup', pickup._id, { driverId: req.body.driverId });
    res.json(pickup);
  } catch (err) { res.status(500).json({ message: 'Could not assign driver.', error: err.message }); }
});

app.get('/api/admin/drivers', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const drivers = await Driver.find().populate('userId', 'name username phone');
    res.json(drivers.map(d => ({
      _id: d._id, userId: d.userId?._id, name: d.userId?.name, username: d.userId?.username, phone: d.userId?.phone,
      status: d.status, truck: d.truck, zone: d.zone, licenseNumber: d.licenseNumber, currentLocation: d.currentLocation, rating: d.rating
    })));
  } catch (err) { res.status(500).json({ message: 'Could not load drivers.', error: err.message }); }
});

app.post('/api/admin/driver', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { name, username, email, password, phone, zone, truck, licenseNumber } = req.body;
    if (!name || !username || !email || !password || !phone || !zone) return res.status(400).json({ message: 'All driver fields are required.' });
    if (!KCCA_ZONES.includes(zone)) return res.status(400).json({ message: 'Please select a valid KCCA zone.' });

    const existing = await User.findOne({ username: username.toLowerCase() });
    if (existing) return res.status(409).json({ message: 'That username is already taken.' });
    const existingEmail = await User.findOne({ email: email.toLowerCase() });
    if (existingEmail) return res.status(409).json({ message: 'That email is already registered.' });

    const hash = await bcrypt.hash(password, 10);
    const user = await User.create({ name, username: username.toLowerCase(), email: email.toLowerCase(), password: hash, role: 'driver', phone, zone: null });
    const driver = await Driver.create({ userId: user._id, zone, truck: truck || 'Truck A-1', licenseNumber, status: 'Offline' });

    res.status(201).json({ message: 'Driver created.', driver });
  } catch (err) { res.status(500).json({ message: 'Could not create driver.', error: err.message }); }
});

app.get('/api/admin/payments', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const transactions = await MomoTransaction.find().sort({ createdAt: -1 }).limit(50).populate('userId', 'name');
    const successful = transactions.filter(t => t.status === 'SUCCESSFUL');
    const mtnRevenue = successful.filter(t => t.network === 'MTN Mobile Money').reduce((s, t) => s + t.amount, 0);
    const airtelRevenue = successful.filter(t => t.network === 'Airtel Money').reduce((s, t) => s + t.amount, 0);

    const paidPickups = await Pickup.find({ serviceType: 'PET Plastics & Recyclables', paymentStatus: 'Incentive Paid' });
    const recyclingPayouts = paidPickups.reduce((s, p) => s + (p.priceUGX || 0), 0);

    res.json({
      mtnRevenue, airtelRevenue, recyclingPayouts,
      transactions: transactions.map(t => ({ reference: t.reference, customer: t.userId?.name || 'Guest', network: t.network, amount: t.amount, status: t.status }))
    });
  } catch (err) { res.status(500).json({ message: 'Could not load payment data.', error: err.message }); }
});

app.get('/api/admin/reports/pickups.csv', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const pickups = await Pickup.find().populate('userId', 'name email').populate('driverId', 'name');
    const header = 'id,client,clientEmail,driver,category,zone,pickupDate,status,paymentStatus,amountUGX';
    const rows = pickups.map(pickup => [pickup._id, pickup.userId?.name, pickup.userId?.email, pickup.driverId?.name, pickup.serviceType, pickup.zone, pickup.pickupDate.toISOString(), pickup.status, pickup.paymentStatus, pickup.priceUGX].map(value => `"${String(value || '').replace(/"/g, '""')}"`).join(','));
    res.type('text/csv').send([header, ...rows].join('\n'));
  } catch (err) { res.status(500).json({ message: 'Could not export pickup report.', error: err.message }); }
});

app.get('/api/admin/audit-logs', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const logs = await AuditLog.find().sort({ createdAt: -1 }).limit(200).populate('actorId', 'name username');
    res.json(logs);
  } catch (err) { res.status(500).json({ message: 'Could not load audit logs.', error: err.message }); }
});

app.get('/api/admin/backup.json', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const [users, drivers, pickups, payments, auditLogs] = await Promise.all([
      User.find().select('-password'), Driver.find(), Pickup.find(), MomoTransaction.find(), AuditLog.find()
    ]);
    res.json({ exportedAt: new Date().toISOString(), users, drivers, pickups, payments, auditLogs });
  } catch (err) { res.status(500).json({ message: 'Could not create backup.', error: err.message }); }
});

app.get('/api/admin/payment-reconciliation', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const transactions = await MomoTransaction.find().sort({ createdAt: -1 });
    const unmatched = transactions.filter(transaction => transaction.status === 'SUCCESSFUL' && !transaction.pickupId);
    const failed = transactions.filter(transaction => transaction.status === 'FAILED');
    res.json({ total: transactions.length, unmatchedSuccessful: unmatched, failedCount: failed.length });
  } catch (err) { res.status(500).json({ message: 'Could not reconcile payments.', error: err.message }); }
});

app.get('/api/admin/forecast', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const since = new Date(Date.now() - 28 * 24 * 60 * 60 * 1000);
    const pickups = await Pickup.find({ createdAt: { $gte: since } });
    const averageWeekly = pickups.length / 4;
    const categoryForecast = Object.fromEntries(WASTE_CATEGORIES.map(category => [category, Math.round(pickups.filter(pickup => pickup.serviceType === category).length / 4)]));
    res.json({ forecastNextWeek: Math.round(averageWeekly), categoryForecast, basedOnDays: 28 });
  } catch (err) { res.status(500).json({ message: 'Could not calculate demand forecast.', error: err.message }); }
});

app.post('/api/admin/notify', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { to, userIds, subject, message, scheduledFor } = req.body;
    
    // Handle bulk send (userIds) or single recipient (to)
    let recipients = [];
    if (userIds && Array.isArray(userIds) && userIds.length > 0) {
      const users = await User.find({ _id: { $in: userIds }, email: { $exists: true, $ne: null } });
      recipients = users.map(u => u.email);
    } else if (to) {
      recipients = [to];
    }
    
    if (!recipients.length || !subject || !message) {
      return res.status(400).json({ message: 'Please select recipients, provide subject and message.' });
    }

    if (scheduledFor) {
      const scheduleDate = new Date(scheduledFor);
      if (Number.isNaN(scheduleDate.getTime()) || scheduleDate <= new Date()) return res.status(400).json({ message: 'Scheduled time must be a valid future date.' });
      const schedule = await ScheduledNotification.create({ userIds: userIds || [], subject, message, scheduledFor: scheduleDate });
      return res.status(202).json({ message: 'Notification scheduled.', scheduleId: schedule._id, scheduledFor: schedule.scheduledFor });
    }

    const result = userIds?.length ? await notifyUsers(userIds, subject, message) : await Promise.allSettled(recipients.map(email => sendEmail(email, subject, message))).then(results => ({
      sentCount: results.filter(result => result.status === 'fulfilled').length,
      failedCount: results.filter(result => result.status === 'rejected').length,
      total: results.length,
      errors: results.filter(result => result.status === 'rejected').map(result => result.reason.message)
    }));
    res.json({ message: 'Notification processing complete.', ...result });
  } catch (err) { 
    console.error(`✘ Bulk notify failed: ${err.message}`);
    res.status(500).json({ message: 'Could not send notifications.', error: err.message }); 
  }
});

// Get all users (clients) for bulk notification
app.get('/api/admin/users-for-notify', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const users = await User.find({ role: 'user', email: { $exists: true, $ne: null } })
      .select('_id name email phone zone')
      .sort({ name: 1 });
    res.json(users);
  } catch (err) {
    res.status(500).json({ message: 'Could not load users.', error: err.message });
  }
});

app.get('/api/admin/scheduled-notifications', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const schedules = await ScheduledNotification.find().sort({ scheduledFor: 1 }).limit(100);
    res.json(schedules);
  } catch (err) { res.status(500).json({ message: 'Could not load scheduled notifications.', error: err.message }); }
});

app.delete('/api/admin/scheduled-notifications/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const schedule = await ScheduledNotification.findOneAndUpdate({ _id: req.params.id, status: 'SCHEDULED' }, { status: 'FAILED', error: 'Cancelled by admin.' }, { new: true });
    if (!schedule) return res.status(404).json({ message: 'Scheduled notification not found.' });
    res.json(schedule);
  } catch (err) { res.status(500).json({ message: 'Could not cancel scheduled notification.', error: err.message }); }
});

// --------------------------------------------------------------------------
// ANALYTICS
// --------------------------------------------------------------------------
app.get('/api/analytics', async (req, res) => {
  try {
    const pickups = await Pickup.find();
    const totalPickups = pickups.length;
    const totalKgCollected = pickups.reduce((s, p) => s + (p.weightKg || 0), 0);
    const co2SavedKg = Math.round(totalKgCollected * 0.62);

    const revenuePickups = pickups.filter(p => ['Paid', 'Incentive Paid'].includes(p.paymentStatus));
    const totalRevenueUGX = revenuePickups.reduce((s, p) => s + (p.priceUGX || 0), 0);

    const categoryBreakdown = {};
    WASTE_CATEGORIES.forEach(c => { categoryBreakdown[c] = pickups.filter(p => p.serviceType === c).length; });

    const zoneBreakdown = {}, zoneRevenue = {};
    KCCA_ZONES.forEach(z => {
      zoneBreakdown[z] = pickups.filter(p => p.zone === z).length;
      zoneRevenue[z] = revenuePickups.filter(p => p.zone === z).reduce((s, p) => s + (p.priceUGX || 0), 0);
    });

    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const pickupsThisWeek = pickups.filter(p => p.createdAt >= weekAgo).length;
    const revenueThisWeek = revenuePickups.filter(p => p.createdAt >= weekAgo).reduce((s, p) => s + (p.priceUGX || 0), 0);

    const revenueTrend = [];
    for (let i = 6; i >= 0; i--) {
      const day = new Date(now); day.setDate(day.getDate() - i);
      const dayStart = new Date(day.setHours(0, 0, 0, 0));
      const dayEnd = new Date(day.setHours(23, 59, 59, 999));
      const value = revenuePickups.filter(p => p.createdAt >= dayStart && p.createdAt <= dayEnd).reduce((s, p) => s + (p.priceUGX || 0), 0);
      revenueTrend.push({ label: dayStart.toLocaleDateString('en-UG', { weekday: 'short' }), value });
    }

    res.json({ totalPickups, totalKgCollected, co2SavedKg, totalRevenueUGX, categoryBreakdown, zoneBreakdown, zoneRevenue, pickupsThisWeek, revenueThisWeek, revenueTrend });
  } catch (err) {
    res.status(500).json({ message: 'Could not compute analytics.', error: err.message });
  }
});

app.get('/api/health', (req, res) => res.json({ status: 'ok', database: databaseStatus, service: 'EcoWaste Uganda API', time: new Date().toISOString() }));

// --------------------------------------------------------------------------
// AUTOMATION WORKER
// --------------------------------------------------------------------------
let lastDailySummaryDate = '';

async function processScheduledNotifications() {
  const schedules = await ScheduledNotification.find({ status: 'SCHEDULED', scheduledFor: { $lte: new Date() } }).limit(20);
  for (const schedule of schedules) {
    try {
      await notifyUsers(schedule.userIds, schedule.subject, schedule.message);
      schedule.status = 'SENT';
      schedule.sentAt = new Date();
      await schedule.save();
    } catch (err) {
      schedule.status = 'FAILED';
      schedule.error = err.message;
      await schedule.save();
    }
  }
}

async function processPickupReminders() {
  const now = Date.now();
  const pickups = await Pickup.find({ status: { $in: ['Pending', 'Assigned'] }, pickupDate: { $gte: new Date(now), $lte: new Date(now + 25 * 60 * 60 * 1000) } });
  for (const pickup of pickups) {
    const hours = (new Date(pickup.pickupDate).getTime() - now) / 3600000;
    if (hours <= 25 && hours > 22 && !pickup.reminder24SentAt) {
      await notifyPickupUser(pickup, 'pickupReminders', 'Pickup reminder: tomorrow', `Reminder: your EcoWaste pickup is scheduled for ${new Date(pickup.pickupDate).toLocaleString('en-UG')} in ${pickup.zone}.`).catch(() => {});
      pickup.reminder24SentAt = new Date();
      await pickup.save();
    } else if (hours <= 2 && !pickup.reminder1SentAt) {
      await notifyPickupUser(pickup, 'pickupReminders', 'Pickup reminder: soon', `Your EcoWaste pickup is scheduled soon at ${new Date(pickup.pickupDate).toLocaleString('en-UG')}. Please keep the waste accessible.`).catch(() => {});
      pickup.reminder1SentAt = new Date();
      await pickup.save();
    }
  }
}

async function processOverdueAlerts() {
  const pickups = await Pickup.find({ status: 'Pending', pickupDate: { $lt: new Date() }, overdueAlertSentAt: { $exists: false } });
  if (!pickups.length) return;
  const admins = await User.find({ role: 'admin', email: { $exists: true, $ne: null } }).select('_id');
  await notifyUsers(admins.map(admin => admin._id), 'Overdue pickup alert', `${pickups.length} pickup(s) are overdue and still pending. Please review the admin dashboard.`).catch(() => {});
  await Pickup.updateMany({ _id: { $in: pickups.map(pickup => pickup._id) } }, { overdueAlertSentAt: new Date() });
}

async function processDriverReminders() {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const nextDay = new Date(Date.now() + 48 * 60 * 60 * 1000);
  const pickups = await Pickup.find({ status: { $in: ['Assigned', 'InProgress'] }, driverId: { $ne: null }, pickupDate: { $gte: tomorrow, $lt: nextDay } });
  const byDriver = new Map();
  pickups.forEach(pickup => byDriver.set(String(pickup.driverId), (byDriver.get(String(pickup.driverId)) || 0) + 1));
  for (const [driverId, count] of byDriver) {
    const driverProfile = await Driver.findOne({ userId: driverId });
    if (driverProfile?.routeReminderSentAt && driverProfile.routeReminderSentAt > new Date(Date.now() - 20 * 60 * 60 * 1000)) continue;
    const driver = await User.findById(driverId).select('email');
    if (driver?.email) {
      await sendEmail(driver.email, 'EcoWaste route reminder', `You have ${count} assigned stop(s) tomorrow. Open the Driver Portal to review your route.`).catch(() => {});
      if (driverProfile) { driverProfile.routeReminderSentAt = new Date(); await driverProfile.save(); }
    }
  }
}

async function sendDailySummary() {
  const today = new Date().toISOString().slice(0, 10);
  if (lastDailySummaryDate === today || new Date().getHours() < 18) return;
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const pickups = await Pickup.find({ createdAt: { $gte: start } });
  const completed = pickups.filter(pickup => pickup.status === 'Completed').length;
  const revenue = pickups.filter(pickup => ['Paid', 'Incentive Paid'].includes(pickup.paymentStatus)).reduce((sum, pickup) => sum + pickup.priceUGX, 0);
  const admins = await User.find({ role: 'admin', email: { $exists: true, $ne: null } }).select('_id');
  await notifyUsers(admins.map(admin => admin._id), 'EcoWaste daily operations summary', `Today: ${pickups.length} new booking(s), ${completed} completed pickup(s), and UGX ${revenue.toLocaleString('en-UG')} recorded.`).catch(() => {});
  lastDailySummaryDate = today;
}

async function runAutomationJobs() {
  try {
    await processScheduledNotifications();
    await processPickupReminders();
    await processOverdueAlerts();
    await processDriverReminders();
    await sendDailySummary();
  } catch (err) { console.error(`✘ Automation worker failed: ${err.message}`); }
}

// --------------------------------------------------------------------------
// SOCKET.IO — live driver location broadcast
// --------------------------------------------------------------------------
io.on('connection', (socket) => {
  socket.on('driver_location', async (data) => {
    try {
      if (data && data.driverId) {
        await Driver.findOneAndUpdate({ userId: data.driverId }, { currentLocation: { lat: data.lat, lng: data.lng, updatedAt: new Date() } });
      }
    } catch (err) { /* non-fatal: keep broadcasting even if persistence fails */ }
    io.emit('location_changed', data);
  });
});

// --------------------------------------------------------------------------
// STARTUP
// --------------------------------------------------------------------------
server.listen(PORT, () => {
  console.log(`✔ EcoWaste Uganda API running on port ${PORT}`);
  mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 8000 })
    .then(() => {
      databaseStatus = 'connected';
      console.log('✔ Connected to MongoDB');
      runAutomationJobs();
      setInterval(runAutomationJobs, 60 * 1000);
    })
    .catch((err) => {
      databaseStatus = 'unavailable';
      console.error('✘ MongoDB connection failed:', err.message);
      server.close(() => process.exit(1));
    });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`✘ Port ${PORT} is already in use. Stop the existing server or choose another PORT.`);
    process.exitCode = 1;
    return;
  }
  throw error;
});

module.exports = { app, server, io };
