'use strict';

const mongoose = require('mongoose');
const { tenantScopeGuardPlugin } = require('./plugins/tenantScopeGuard.plugin');

const PRECEDENT_BRIEF_CATEGORIES = ['MCA', 'SEBI', 'GST', 'Income Tax', 'General'];

const keyDocumentSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    driveFileId: {
      type: String,
      trim: true,
      default: null,
      maxlength: 256,
    },
    driveUrl: {
      type: String,
      trim: true,
      default: null,
      maxlength: 2048,
    },
    docType: {
      type: String,
      trim: true,
      default: 'Document',
      maxlength: 120,
    },
  },
  { _id: false }
);

const precedentBriefSchema = new mongoose.Schema(
  {
    firmId: {
      type: String,
      required: [true, 'Firm ID is required'],
      trim: true,
      index: true,
    },
    docketId: {
      type: String,
      required: [true, 'Docket ID is required'],
      trim: true,
      index: true,
    },
    caseNumber: {
      type: String,
      trim: true,
      default: null,
    },
    title: {
      type: String,
      required: [true, 'Precedent title is required'],
      trim: true,
      maxlength: 300,
    },
    category: {
      type: String,
      enum: PRECEDENT_BRIEF_CATEGORIES,
      default: 'General',
      index: true,
    },
    summary: {
      type: String,
      required: [true, 'Summary is required'],
      trim: true,
      maxlength: 3000,
    },
    executionSteps: {
      type: [String],
      default: [],
    },
    checkerLessons: {
      type: [String],
      default: [],
    },
    keyDocuments: {
      type: [keyDocumentSchema],
      default: [],
    },
    status: {
      type: String,
      enum: ['generated', 'edited'],
      default: 'generated',
    },
    generatedByModel: {
      type: String,
      trim: true,
      default: null,
    },
    createdBy: {
      type: String,
      trim: true,
      uppercase: true,
      default: 'SYSTEM',
    },
    updatedBy: {
      type: String,
      trim: true,
      uppercase: true,
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

precedentBriefSchema.index({ firmId: 1, docketId: 1 }, { unique: true });
precedentBriefSchema.index({ firmId: 1, category: 1, createdAt: -1 });
precedentBriefSchema.index({ firmId: 1, createdAt: -1 });
precedentBriefSchema.index({ firmId: 1, title: 'text', summary: 'text' });

precedentBriefSchema.plugin(tenantScopeGuardPlugin);

const PrecedentBrief = mongoose.models.PrecedentBrief || mongoose.model('PrecedentBrief', precedentBriefSchema);

module.exports = PrecedentBrief;
module.exports.PRECEDENT_BRIEF_CATEGORIES = PRECEDENT_BRIEF_CATEGORIES;
