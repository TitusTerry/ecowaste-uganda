const express = require('express');
const { MomoTransaction } = require('../../models');
const { authenticateToken } = require('../middleware/auth');
const { NETWORKS, createReference, requestPayment, checkPayment } = require('../services/mobile-money');
const { notifyUser } = require('../services/notifications');

const router = express.Router();

function simulateGatewayCall(transaction) {
  const processingMs = 2500 + Math.random() * 2000;
  setTimeout(async () => {
    const approved = Math.random() < 0.92;
    transaction.status = approved ? 'SUCCESSFUL' : 'FAILED';
    await transaction.save();
    notifyUser(transaction.userId, 'paymentReceipts', approved ? 'Mobile Money payment approved' : 'Mobile Money payment failed', approved
      ? `Your Mobile Money payment of UGX ${transaction.amount.toLocaleString('en-UG')} was approved. We are finalizing your pickup.`
      : `Your Mobile Money payment of UGX ${transaction.amount.toLocaleString('en-UG')} was not approved. Please try again.`).catch(() => {});
  }, processingMs);
}

router.post('/initiate', authenticateToken, async (req, res) => {
  let transaction;
  try {
    const { amount, phone, network, purpose } = req.body;
    const parsedAmount = Number(amount);
    if (!Number.isSafeInteger(parsedAmount) || parsedAmount <= 0 || !phone || !network) {
      return res.status(400).json({ message: 'A positive whole-number amount, phone and network are required.' });
    }
    if (!NETWORKS.includes(network)) return res.status(400).json({ message: 'Unsupported Mobile Money network.' });

    const reference = createReference(network);
    transaction = await MomoTransaction.create({ reference, userId: req.user.id, network, phone, amount: parsedAmount, purpose, status: 'PENDING' });
    const gateway = await requestPayment({ reference, amount: parsedAmount, phone, network });
    transaction.providerReference = gateway.providerReference;
    await transaction.save();
    if (gateway.mode === 'simulation') simulateGatewayCall(transaction);
    res.status(202).json({ reference, status: 'PENDING', mode: gateway.mode, message: `A payment prompt was sent to ${phone} on ${network}.` });
  } catch (error) {
    if (transaction) {
      transaction.status = 'FAILED';
      await transaction.save().catch(() => {});
    }
    res.status(502).json({ message: 'Could not initiate Mobile Money payment.', error: error.message });
  }
});

router.get('/status/:reference', authenticateToken, async (req, res) => {
  try {
    const transaction = await MomoTransaction.findOne({ reference: req.params.reference, userId: req.user.id });
    if (!transaction) return res.status(404).json({ message: 'Transaction not found.' });
    if (transaction.status === 'PENDING') {
      const providerStatus = await checkPayment({ providerReference: transaction.providerReference, network: transaction.network });
      if (providerStatus) {
        transaction.status = providerStatus;
        await transaction.save();
      }
    }
    res.json({ reference: transaction.reference, status: transaction.status, amount: transaction.amount });
  } catch (error) {
    res.status(502).json({ message: 'Could not check payment status.', error: error.message });
  }
});

module.exports = router;
