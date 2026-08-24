const express = require('express');
const bcrypt = require('bcryptjs');
const { User, Driver } = require('../../models');
const { KCCA_ZONES } = require('../../models');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(authenticateToken, requireRole('admin'));

router.get('/', async (req, res) => {
  try {
    const users = await User.find({ role: { $ne: 'admin' } }).sort({ createdAt: -1 }).select('-password');
    res.json(users);
  } catch (error) { res.status(500).json({ message: 'Could not load customers.', error: error.message }); }
});

router.get('/for-notify', async (req, res) => {
  try {
    const users = await User.find({ role: 'user', email: { $exists: true, $ne: null } }).select('_id name email phone zone').sort({ name: 1 });
    res.json(users);
  } catch (error) { res.status(500).json({ message: 'Could not load users.', error: error.message }); }
});

router.post('/driver', async (req, res) => {
  try {
    const { name, username, email, password, phone, zone, truck, licenseNumber } = req.body;
    if (!name || !username || !email || !password || !phone || !zone) return res.status(400).json({ message: 'All driver fields are required.' });
    if (!KCCA_ZONES.includes(zone)) return res.status(400).json({ message: 'Please select a valid KCCA zone.' });
    if (await User.findOne({ $or: [{ username: username.toLowerCase() }, { email: email.toLowerCase() }] })) return res.status(409).json({ message: 'That username or email is already registered.' });
    const user = await User.create({ name, username: username.toLowerCase(), email: email.toLowerCase(), password: await bcrypt.hash(password, 10), role: 'driver', phone, zone: null });
    const driver = await Driver.create({ userId: user._id, zone, truck: truck || 'Truck A-1', licenseNumber, status: 'Offline' });
    res.status(201).json({ message: 'Driver created.', driver });
  } catch (error) { res.status(500).json({ message: 'Could not create driver.', error: error.message }); }
});

module.exports = router;
