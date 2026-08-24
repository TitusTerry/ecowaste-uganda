const express = require('express');
const { SupportTicket, RefundRequest, Pickup } = require('../../models');
const { authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(authenticateToken);

router.get('/faq', (req, res) => res.json([
  { question: 'How do I book a pickup?', answer: 'Choose Book Pickup, select your waste category, zone, address and date, then confirm.' },
  { question: 'How do Mobile Money payments work?', answer: 'Enter your phone number, choose your network and approve the payment prompt on your phone.' },
  { question: 'What if my pickup is missed?', answer: 'Open Support, choose Missed pickup and include the pickup date and address.' },
  { question: 'How do I request a refund?', answer: 'Open Support, choose Payment problem or Incorrect charge and include the amount and reason.' }
]));

router.get('/tickets', async (req, res) => {
  try {
    const filter = req.user.role === 'admin' ? {} : { userId: req.user.id };
    res.json(await SupportTicket.find(filter).sort({ createdAt: -1 }).populate('userId', 'name phone').populate('pickupId', 'serviceType pickupDate priceUGX'));
  } catch (error) { res.status(500).json({ message: 'Could not load support tickets.', error: error.message }); }
});

router.get('/admin-summary', requireRole('admin'), async (req, res) => {
  try {
    const [openTickets, highPriority, requestedRefunds, approvedRefunds] = await Promise.all([
      SupportTicket.countDocuments({ status: { $in: ['Open', 'In progress'] } }),
      SupportTicket.countDocuments({ priority: 'High', status: { $nin: ['Resolved', 'Closed'] } }),
      RefundRequest.countDocuments({ status: 'Requested' }),
      RefundRequest.aggregate([{ $match: { status: { $in: ['Approved', 'Paid'] } } }, { $group: { _id: null, total: { $sum: '$amountUGX' } } }])
    ]);
    res.json({ openTickets, highPriority, requestedRefunds, approvedRefundsUGX: approvedRefunds[0]?.total || 0 });
  } catch (error) { res.status(500).json({ message: 'Could not load support summary.', error: error.message }); }
});

router.post('/tickets', async (req, res) => {
  try {
    const { category, subject, message, pickupId, attachmentUrl, priority } = req.body;
    if (!subject || !message) return res.status(400).json({ message: 'Subject and message are required.' });
    if (pickupId && !(await Pickup.exists({ _id: pickupId, userId: req.user.id }))) return res.status(404).json({ message: 'Pickup not found.' });
    const ticket = await SupportTicket.create({ userId: req.user.id, pickupId: pickupId || null, category, subject, message, attachmentUrl, priority });
    res.status(201).json(ticket);
  } catch (error) { res.status(500).json({ message: 'Could not create support ticket.', error: error.message }); }
});

router.post('/refunds', async (req, res) => {
  try {
    const { pickupId, amountUGX, reason } = req.body;
    const amount = Number(amountUGX);
    if (!Number.isSafeInteger(amount) || amount <= 0 || !reason) return res.status(400).json({ message: 'A positive amount and refund reason are required.' });
    if (pickupId && !(await Pickup.exists({ _id: pickupId, userId: req.user.id }))) return res.status(404).json({ message: 'Pickup not found.' });
    res.status(201).json(await RefundRequest.create({ userId: req.user.id, pickupId: pickupId || null, amountUGX: amount, reason }));
  } catch (error) { res.status(500).json({ message: 'Could not request refund.', error: error.message }); }
});

router.patch('/tickets/:id', requireRole('admin'), async (req, res) => {
  try {
    const update = {};
    if (['Open', 'In progress', 'Resolved', 'Closed'].includes(req.body.status)) update.status = req.body.status;
    if (typeof req.body.adminReply === 'string') { update.adminReply = req.body.adminReply; update.repliedAt = new Date(); }
    const ticket = await SupportTicket.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!ticket) return res.status(404).json({ message: 'Support ticket not found.' });
    res.json(ticket);
  } catch (error) { res.status(500).json({ message: 'Could not update support ticket.', error: error.message }); }
});

router.get('/refunds', requireRole('admin'), async (req, res) => {
  try { res.json(await RefundRequest.find().sort({ createdAt: -1 }).populate('userId', 'name phone').populate('pickupId', 'serviceType')); }
  catch (error) { res.status(500).json({ message: 'Could not load refund requests.', error: error.message }); }
});

router.patch('/refunds/:id', requireRole('admin'), async (req, res) => {
  try {
    const allowed = ['Requested', 'Approved', 'Rejected', 'Paid'];
    if (!allowed.includes(req.body.status)) return res.status(400).json({ message: 'Invalid refund status.' });
    const refund = await RefundRequest.findByIdAndUpdate(req.params.id, { status: req.body.status, adminNote: req.body.adminNote || '' }, { new: true });
    if (!refund) return res.status(404).json({ message: 'Refund request not found.' });
    res.json(refund);
  } catch (error) { res.status(500).json({ message: 'Could not update refund request.', error: error.message }); }
});

module.exports = router;
