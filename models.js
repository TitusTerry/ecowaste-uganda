const mongoose = require('mongoose');

// KCCA administrative divisions used for zoning, routing and analytics.
const KCCA_ZONES = ['Kampala Central', 'Nakawa', 'Kawempe', 'Makindye', 'Rubaga'];

// Waste categories tailored to Kampala's collection needs: organic/market
// waste and PET plastics are tracked separately from general household and
// hazardous/e-waste streams so recycling initiatives can be measured.
const WASTE_CATEGORIES = [
  'General Household Waste',
  'Organic / Market Waste',
  'PET Plastics & Recyclables',
  'E-Waste / Hazardous',
  'Bulky & Construction Debris'
];

const notificationPreferenceSchema = new mongoose.Schema({
  bookingConfirmation: { type: Boolean, default: true },
  pickupReminders: { type: Boolean, default: true },
  statusUpdates: { type: Boolean, default: true },
  paymentReceipts: { type: Boolean, default: true },
  recyclingPayouts: { type: Boolean, default: true },
  announcements: { type: Boolean, default: true }
}, { _id: false });

// --- USER SCHEMA ---
// A single collection holds residents, admins and driver logins. Driver-only
// operational data (truck, license, live location) lives in the Driver
// profile below, referenced back to this User so there is exactly one
// source of truth for authentication.
const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  username: { type: String, required: true, unique: true, trim: true, lowercase: true },
  password: { type: String, required: true }, // bcrypt hash
  email: { type: String, required: true, trim: true, lowercase: true },
  notificationPreferences: { type: notificationPreferenceSchema, default: () => ({}) },
  role: { type: String, enum: ['user', 'admin', 'driver'], default: 'user' },
  phone: { type: String, required: true },     // E.164, e.g. +2567XXXXXXXX — used for Mobile Money
  zone: { type: String, enum: KCCA_ZONES, default: null }, // resident's home KCCA division
}, { timestamps: true });

// --- DRIVER PROFILE SCHEMA (extends a User with role 'driver') ---
const driverSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  status: { type: String, enum: ['On Duty', 'On Break', 'Offline'], default: 'Offline' },
  truck: { type: String, default: 'Truck A-1' },
  zone: { type: String, enum: KCCA_ZONES, required: true }, // primary KCCA division assignment
  licenseNumber: { type: String }, // NEMA driver/vehicle permit number
  currentLocation: {
    lat: { type: Number },
    lng: { type: Number },
    updatedAt: { type: Date }
  },
  routeReminderSentAt: { type: Date },
  attendance: [{ date: { type: Date }, status: { type: String, enum: ['Present', 'Absent', 'Late'] } }],
  earningsUGX: { type: Number, default: 0 },
  rating: { type: Number, default: 5, min: 1, max: 5 },
}, { timestamps: true });

// --- PICKUP SCHEMA ---
const pickupSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  driverId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }, // driver's User _id

  serviceType: { type: String, enum: WASTE_CATEGORIES, required: true },
  weightKg: { type: Number, default: 5 },

  zone: { type: String, enum: KCCA_ZONES, required: true },
  address: { type: String },
  location: {
    lat: { type: Number, default: 0.3476 },
    lng: { type: Number, default: 32.5825 },
  },

  pickupDate: { type: Date, required: true },
  originalPickupDate: { type: Date },
  cancellationReason: { type: String },
  proofOfCollection: {
    imageUrl: { type: String },
    signature: { type: String },
    capturedAt: { type: Date }
  },
  permitNumber: { type: String }, // required for hazardous/e-waste, NEMA compliance

  currency: { type: String, default: 'UGX' },
  priceUGX: { type: Number, default: 0 },
  paymentMethod: { type: String, enum: ['MTN Mobile Money', 'Airtel Money', 'Cash', 'Free', 'Incentive Payout'], default: 'Cash' },
  paymentStatus: { type: String, enum: ['Pending', 'Paid', 'Failed', 'Free', 'Incentive Pending', 'Incentive Paid'], default: 'Pending' },
  momoReference: { type: String },
  momoPhone: { type: String },

  status: { type: String, enum: ['Pending', 'Assigned', 'InProgress', 'Completed', 'Cancelled'], default: 'Pending' },
  reminder24SentAt: { type: Date },
  reminder1SentAt: { type: Date },
  overdueAlertSentAt: { type: Date },
  rating: { type: Number, min: 1, max: 5 },
  ratingComment: { type: String },
  notes: { type: String },
}, { timestamps: true });

// --- MOBILE MONEY TRANSACTION LOG ---
// Kept separate from Pickup so payment attempts (including failed/expired
// prompts) are auditable independent of the booking they were for.
const momoTransactionSchema = new mongoose.Schema({
  reference: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  pickupId: { type: mongoose.Schema.Types.ObjectId, ref: 'Pickup', default: null },
  network: { type: String, enum: ['MTN Mobile Money', 'Airtel Money'], required: true },
  phone: { type: String, required: true },
  amount: { type: Number, required: true },
  purpose: { type: String },
  providerReference: { type: String },
  status: { type: String, enum: ['PENDING', 'SUCCESSFUL', 'FAILED'], default: 'PENDING' },
}, { timestamps: true });

const scheduledNotificationSchema = new mongoose.Schema({
  userIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  subject: { type: String, required: true },
  message: { type: String, required: true },
  scheduledFor: { type: Date, required: true },
  sentAt: { type: Date },
  status: { type: String, enum: ['SCHEDULED', 'SENT', 'FAILED'], default: 'SCHEDULED' },
  error: { type: String }
}, { timestamps: true });

const auditLogSchema = new mongoose.Schema({
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  action: { type: String, required: true },
  entityType: { type: String, required: true },
  entityId: { type: mongoose.Schema.Types.ObjectId },
  details: { type: mongoose.Schema.Types.Mixed }
}, { timestamps: true });

const supportTicketSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  pickupId: { type: mongoose.Schema.Types.ObjectId, ref: 'Pickup', default: null },
  category: { type: String, enum: ['Missed pickup', 'Payment problem', 'Incorrect charge', 'Damaged property', 'General help', 'Complaint'], default: 'General help' },
  subject: { type: String, required: true, trim: true },
  message: { type: String, required: true, trim: true },
  attachmentUrl: { type: String, default: '' },
  priority: { type: String, enum: ['Low', 'Normal', 'High'], default: 'Normal' },
  status: { type: String, enum: ['Open', 'In progress', 'Resolved', 'Closed'], default: 'Open' },
  adminReply: { type: String, default: '' },
  repliedAt: { type: Date }
}, { timestamps: true });

const refundRequestSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  pickupId: { type: mongoose.Schema.Types.ObjectId, ref: 'Pickup', default: null },
  amountUGX: { type: Number, required: true, min: 1 },
  reason: { type: String, required: true, trim: true },
  status: { type: String, enum: ['Requested', 'Approved', 'Rejected', 'Paid'], default: 'Requested' },
  adminNote: { type: String, default: '' }
}, { timestamps: true });

const User = mongoose.model('User', userSchema);
const Driver = mongoose.model('Driver', driverSchema);
const Pickup = mongoose.model('Pickup', pickupSchema);
const MomoTransaction = mongoose.model('MomoTransaction', momoTransactionSchema);
const ScheduledNotification = mongoose.model('ScheduledNotification', scheduledNotificationSchema);
const AuditLog = mongoose.model('AuditLog', auditLogSchema);
const SupportTicket = mongoose.model('SupportTicket', supportTicketSchema);
const RefundRequest = mongoose.model('RefundRequest', refundRequestSchema);

module.exports = { User, Driver, Pickup, MomoTransaction, ScheduledNotification, AuditLog, SupportTicket, RefundRequest, KCCA_ZONES, WASTE_CATEGORIES };
