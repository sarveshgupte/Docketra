const mongoose = require('mongoose');

const eodDigestAttentionItemSchema = new mongoose.Schema({
  caseId: { type: String, required: true, trim: true },
  caseNumber: { type: String, default: null, trim: true },
  title: { type: String, default: '', trim: true },
  reason: { type: String, required: true, trim: true },
  dueDate: { type: Date, default: null },
  returnCount: { type: Number, min: 0, default: 0 },
  assigneeXID: { type: String, default: null, trim: true, uppercase: true },
}, { _id: false });

const eodDigestActiveUserSchema = new mongoose.Schema({
  userId: { type: String, required: true, trim: true },
  xID: { type: String, default: null, trim: true, uppercase: true },
  name: { type: String, required: true, trim: true },
  role: { type: String, default: 'USER', trim: true, uppercase: true },
  eventsCount: { type: Number, min: 0, default: 0 },
  docketsMoved: { type: Number, min: 0, default: 0 },
  highlights: { type: [String], default: [] },
  readableSummary: { type: String, default: '', trim: true },
}, { _id: false });

const eodDigestZeroActivityUserSchema = new mongoose.Schema({
  userId: { type: String, required: true, trim: true },
  xID: { type: String, default: null, trim: true, uppercase: true },
  name: { type: String, required: true, trim: true },
  role: { type: String, default: 'USER', trim: true, uppercase: true },
  statusText: { type: String, default: 'No docket updates logged today', trim: true },
}, { _id: false });

const eodDigestUserNarrativeSchema = new mongoose.Schema({
  userId: { type: String, required: true, trim: true },
  readableSummary: { type: String, required: true, trim: true },
}, { _id: false });

const eodDigestSchema = new mongoose.Schema({
  firmId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Firm',
    required: true,
    index: true,
  },
  managerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  managerXID: {
    type: String,
    default: null,
    trim: true,
    uppercase: true,
  },
  managerName: {
    type: String,
    default: '',
    trim: true,
  },
  managerEmail: {
    type: String,
    default: '',
    trim: true,
    lowercase: true,
  },
  scope: {
    type: String,
    enum: ['DIRECT', 'FIRM'],
    default: 'DIRECT',
    required: true,
  },
  dateKey: {
    type: String,
    required: true,
    trim: true,
    match: /^\d{4}-\d{2}-\d{2}$/,
  },
  windowStartAt: { type: Date, required: true },
  windowEndAt: { type: Date, required: true },
  metrics: {
    activeTeamMembers: { type: Number, min: 0, default: 0 },
    totalTeamMembers: { type: Number, min: 0, default: 0 },
    docketsMoved: { type: Number, min: 0, default: 0 },
    totalActivityEvents: { type: Number, min: 0, default: 0 },
    awaitingCheckerReview: { type: Number, min: 0, default: 0 },
    returnedMultipleTimesCount: { type: Number, min: 0, default: 0 },
    dueWithin3DaysCount: { type: Number, min: 0, default: 0 },
  },
  attentionItems: {
    type: [eodDigestAttentionItemSchema],
    default: [],
  },
  activeUsers: {
    type: [eodDigestActiveUserSchema],
    default: [],
  },
  zeroActivityUsers: {
    type: [eodDigestZeroActivityUserSchema],
    default: [],
  },
  narrative: {
    executiveSummary: { type: String, default: '', trim: true },
    attentionHighlights: { type: [String], default: [] },
    userSummaries: { type: [eodDigestUserNarrativeSchema], default: [] },
  },
  narrativeSource: {
    type: String,
    enum: ['gemini', 'fallback'],
    default: 'fallback',
  },
  whatsappMarkdown: {
    type: String,
    default: '',
  },
  emailStatus: {
    type: String,
    enum: ['pending', 'sent', 'skipped', 'failed'],
    default: 'pending',
  },
  emailSentAt: { type: Date, default: null },
  emailError: { type: String, default: null },
  generatedAt: { type: Date, default: Date.now },
}, {
  collection: 'eod_digests',
  timestamps: true,
  versionKey: false,
});

eodDigestSchema.index({ firmId: 1, managerId: 1, scope: 1, dateKey: 1 }, { unique: true });
eodDigestSchema.index({ firmId: 1, managerId: 1, dateKey: -1 });

module.exports = mongoose.models.EodDigest || mongoose.model('EodDigest', eodDigestSchema);
