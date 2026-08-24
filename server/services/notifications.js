const nodemailer = require('nodemailer');
const { User, AuditLog } = require('../../models');

const emailTransporter = process.env.EMAIL_USER && process.env.EMAIL_PASS ? nodemailer.createTransport({
  host: process.env.EMAIL_HOST || 'smtp.gmail.com',
  port: Number(process.env.EMAIL_PORT || 587),
  secure: process.env.EMAIL_SECURE === 'true',
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
  tls: { rejectUnauthorized: false },
  pool: true,
  maxConnections: 3,
  maxMessages: 100
}) : null;

function escapeHtml(value) {
  return String(value || '').replace(/[&<>'"]/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  }[character]));
}

async function sendEmail(to, subject, message) {
  if (!emailTransporter || !to) return { simulated: true };
  return emailTransporter.sendMail({
    from: `${process.env.EMAIL_FROM_NAME || 'EcoWaste Uganda'} <${process.env.EMAIL_USER}>`,
    to, subject, text: message,
    html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto"><h2 style="color:#c1440e">EcoWaste Uganda</h2><div style="background:#f5efe6;padding:20px;border-radius:8px"><h3>${escapeHtml(subject)}</h3><p style="white-space:pre-wrap;line-height:1.6">${escapeHtml(message)}</p></div><small>This is an automated notification from EcoWaste Uganda.</small></div>`
  });
}

async function sendOptionalChannel(phone, subject, message) {
  const webhook = process.env.SMS_WEBHOOK_URL || process.env.WHATSAPP_WEBHOOK_URL;
  if (!webhook || !phone) return;
  try {
    await fetch(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: phone, subject, message }) });
  } catch (error) { console.error(`Optional message channel failed: ${error.message}`); }
}

async function notifyUser(userId, preference, subject, message) {
  const user = await User.findById(userId).select('name email phone role notificationPreferences');
  if (!user?.email || user.notificationPreferences?.[preference] === false) return false;
  await sendEmail(user.email, subject, message);
  await sendOptionalChannel(user.role === 'admin' ? (process.env.WHATSAPP_ADMIN_NUMBER || user.phone) : user.phone, subject, message);
  return true;
}

async function notifyUsers(userIds, subject, message, preference = 'announcements') {
  const users = await User.find({ _id: { $in: userIds }, email: { $exists: true, $ne: null } }).select('email notificationPreferences');
  const recipients = users.filter(user => user.notificationPreferences?.[preference] !== false).map(user => user.email);
  if (!recipients.length) return { sentCount: 0, failedCount: 0, total: 0, errors: [] };
  if (!emailTransporter) return { sentCount: recipients.length, failedCount: 0, total: recipients.length, errors: [] };
  const results = await Promise.allSettled(recipients.map(email => sendEmail(email, subject, message)));
  const failed = results.filter(result => result.status === 'rejected');
  return { sentCount: results.length - failed.length, failedCount: failed.length, total: recipients.length, errors: failed.map(result => result.reason.message) };
}

async function writeAudit(actorId, action, entityType, entityId, details = {}) {
  try { await AuditLog.create({ actorId, action, entityType, entityId, details }); }
  catch (error) { console.error(`Audit log failed: ${error.message}`); }
}

module.exports = { sendEmail, notifyUser, notifyUsers, writeAudit };
