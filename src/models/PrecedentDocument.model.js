const mongoose = require('mongoose');

const PRECEDENT_SYNC_STATUSES = ['PENDING', 'INDEXING', 'INDEXED', 'FAILED'];

const precedentDocumentSchema = new mongoose.Schema(
  {
    firmId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Firm',
      required: [true, 'Firm ID is required'],
      index: true,
    },
    driveFileId: {
      type: String,
      required: [true, 'Google Drive file ID is required'],
      trim: true,
    },
    driveWebViewLink: {
      type: String,
      default: null,
      trim: true,
    },
    geminiDocumentName: {
      type: String,
      default: null,
      trim: true,
      index: true,
    },
    title: {
      type: String,
      required: [true, 'Document title is required'],
      trim: true,
      maxlength: [300, 'Document title cannot exceed 300 characters'],
    },
    mimeType: {
      type: String,
      default: 'application/pdf',
      trim: true,
    },
    statutoryDomain: {
      type: String,
      default: 'General',
      trim: true,
      maxlength: [100, 'Statutory domain cannot exceed 100 characters'],
    },
    docType: {
      type: String,
      default: 'Precedent',
      trim: true,
      maxlength: [100, 'Document type cannot exceed 100 characters'],
    },
    fiscalYear: {
      type: String,
      default: null,
      trim: true,
      maxlength: [32, 'Fiscal year cannot exceed 32 characters'],
    },
    driveModifiedTime: {
      type: Date,
      default: null,
    },
    syncStatus: {
      type: String,
      enum: PRECEDENT_SYNC_STATUSES,
      default: 'PENDING',
      index: true,
    },
    lastError: {
      type: String,
      default: null,
    },
    indexedAt: {
      type: Date,
      default: null,
    },
    createdByXid: {
      type: String,
      default: null,
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

precedentDocumentSchema.index({ firmId: 1, driveFileId: 1 }, { unique: true });
precedentDocumentSchema.index({ firmId: 1, syncStatus: 1, updatedAt: -1 });
precedentDocumentSchema.index({ firmId: 1, statutoryDomain: 1, docType: 1 });

const PrecedentDocument = mongoose.model('PrecedentDocument', precedentDocumentSchema);

module.exports = PrecedentDocument;
module.exports.PRECEDENT_SYNC_STATUSES = PRECEDENT_SYNC_STATUSES;
