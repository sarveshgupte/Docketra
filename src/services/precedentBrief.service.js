'use strict';

const mongoose = require('mongoose');
const Case = require('../models/Case.model');
const Firm = require('../models/Firm.model');
const Attachment = require('../models/Attachment.model');
const Comment = require('../models/Comment.model');
const DocketAudit = require('../models/DocketAudit.model');
const PrecedentBrief = require('../models/PrecedentBrief.model');
const geminiProvider = require('./ai/providers/gemini.provider');
const { escapeRegExp } = require('../utils/regexp.utils');
const log = require('../utils/log');

const { PRECEDENT_BRIEF_CATEGORIES } = PrecedentBrief;

const PRECEDENT_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    category: { type: 'STRING', enum: PRECEDENT_BRIEF_CATEGORIES },
    summary: { type: 'STRING' },
    executionSteps: { type: 'ARRAY', items: { type: 'STRING' } },
    checkerLessons: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['title', 'category', 'summary', 'executionSteps', 'checkerLessons'],
};

const SYSTEM_INSTRUCTION = [
  'You are an institutional knowledge analyst for an Indian CS, CA, Tax, and Corporate Legal practice.',
  'Generate a concise, accurate Precedent Brief so future staff can execute similar filings cleanly and pass checker review on the first attempt.',
  'Use only the provided structured metadata (title, checklist items, completion/reviewer notes, maker-checker remarks, and document names/types).',
  'Never invent facts, statutory sections, or document names not present in the context.',
  'Return strictly valid JSON matching the requested schema.',
].join(' ');

function getCaseNumberCandidates(id) {
  if (!id) return [];
  const normalized = String(id).trim().replace(/[_\s]+/g, '-').toUpperCase();
  const candidates = [String(id).trim()];
  const prefixMatch = normalized.match(/^(CASE|DOCKET)-(.+)$/i);
  if (prefixMatch) {
    const prefix = prefixMatch[1].toUpperCase();
    const bare = prefixMatch[2];
    const alt = prefix === 'CASE' ? 'DOCKET' : 'CASE';
    candidates.push(`${prefix}-${bare}`, `${alt}-${bare}`, bare);
  } else {
    candidates.push(normalized, `CASE-${normalized}`, `DOCKET-${normalized}`);
  }
  return [...new Set(candidates)];
}

function makeDocketQuery(docketId, firmId) {
  const candidates = getCaseNumberCandidates(docketId);
  const query = {
    firmId: String(firmId),
    $or: [{ caseId: { $in: candidates } }, { caseNumber: { $in: candidates } }],
  };
  if (mongoose.Types.ObjectId.isValid(docketId)) {
    query.$or.push({ caseInternalId: docketId }, { _id: docketId });
  }
  return query;
}

function inferStatutoryCategory(...inputs) {
  const text = inputs.filter(Boolean).join(' ').toLowerCase();
  if (/\b(mca|roc|aoc-4|mgt-7|dir-3|incorporation|companies act|llp|secretarial|csr|pas-3|sh-7)\b/.test(text)) {
    return 'MCA';
  }
  if (/\b(sebi|lodr|listing|pit|sast|icdr|merchant)\b/.test(text)) {
    return 'SEBI';
  }
  if (/\b(gst|gstr|itc|e-way|hsn|cgst|sgst|igst)\b/.test(text)) {
    return 'GST';
  }
  if (/\b(income tax|itr|3cd|tax audit|tds|26as|ais|form 15|advance tax|assessment)\b/.test(text)) {
    return 'Income Tax';
  }
  return 'General';
}

function normalizeCategory(rawCategory, ...fallbacks) {
  const matched = PRECEDENT_BRIEF_CATEGORIES.find(
    (item) => item.toLowerCase() === String(rawCategory || '').trim().toLowerCase()
  );
  return matched || inferStatutoryCategory(rawCategory, ...fallbacks);
}

function resolveDocType(attachment = {}) {
  const mime = String(attachment.mimeType || '').toLowerCase();
  const name = String(attachment.fileName || '').toLowerCase();
  if (mime.includes('pdf') || name.endsWith('.pdf')) return 'PDF';
  if (mime.includes('spreadsheet') || mime.includes('excel') || /\.(xlsx?|csv)$/i.test(name)) return 'Spreadsheet';
  if (mime.includes('word') || /\.(docx?|rtf)$/i.test(name)) return 'Document';
  if (mime.startsWith('image/')) return 'Image';
  if (attachment.source === 'client_upload') return 'Client Upload';
  return 'File';
}

function buildKeyDocuments(attachments = []) {
  const seen = new Set();
  const docs = [];

  for (const att of attachments) {
    const driveFileId = att.driveFileId || att.storageFileId || null;
    const driveUrl = att.webViewLink
      || (driveFileId ? `https://drive.google.com/file/d/${encodeURIComponent(driveFileId)}/view` : (att.fileUrl || null));
    const name = String(att.fileName || '').trim();
    if (!name) continue;

    const dedupeKey = `${name.toLowerCase()}::${driveFileId || ''}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    docs.push({
      name: name.slice(0, 300),
      driveFileId: driveFileId ? String(driveFileId).slice(0, 256) : null,
      driveUrl: driveUrl ? String(driveUrl).slice(0, 2048) : null,
      docType: resolveDocType(att),
    });
  }

  return docs;
}

function cleanStringList(items = [], maxItems = 12, maxLen = 500) {
  if (!Array.isArray(items)) return [];
  return [...new Set(
    items
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .map((item) => item.slice(0, maxLen))
  )].slice(0, maxItems);
}

async function isPrecedentBriefsEnabledForFirm(firmId) {
  const normalized = String(firmId || '').trim();
  if (!normalized) return true;
  const query = mongoose.Types.ObjectId.isValid(normalized)
    ? { _id: normalized }
    : { firmId: normalized.toUpperCase() };
  const firm = await Firm.findOne(query).select('settings.firm.precedentBriefsEnabled').lean();
  return firm?.settings?.firm?.precedentBriefsEnabled !== false;
}

async function gatherDocketStructuredContext(docket, firmId) {
  const docketKeys = [...new Set([docket.caseId, docket.caseNumber].filter(Boolean))];
  const [attachments, comments, audits] = await Promise.all([
    Attachment.find({ firmId: String(firmId), caseId: { $in: docketKeys } })
      .select('fileName driveFileId storageFileId webViewLink fileUrl mimeType source description createdAt')
      .sort({ createdAt: -1 })
      .limit(40)
      .lean(),
    Comment.find({ firmId: String(firmId), caseId: { $in: docketKeys } })
      .select('text createdByXID createdAt')
      .sort({ createdAt: -1 })
      .limit(25)
      .lean(),
    DocketAudit.find({ firmId: String(firmId), docketId: { $in: docketKeys } })
      .select('event action qcOutcome userId metadata createdAt')
      .sort({ createdAt: -1 })
      .limit(25)
      .lean(),
  ]);

  const checklist = (Array.isArray(docket.checklist) ? docket.checklist : []).map((item) => ({
    title: String(item.title || '').trim(),
    description: String(item.description || '').trim(),
    status: item.status || (item.completed ? 'accepted' : 'requested'),
    completed: Boolean(item.completed),
    reviewerNotes: String(item.reviewerNotes || '').trim(),
    uploadedFileName: item.uploadedFileName || null,
  }));

  const checkerRemarks = [];
  if (docket.qc?.comment) {
    checkerRemarks.push(`QC (${docket.qc.status || 'REVIEW'}): ${docket.qc.comment}`);
  }
  if (docket.approval_stage?.decision_comment) {
    checkerRemarks.push(`Approval (${docket.approval_stage.status || 'DECIDED'}): ${docket.approval_stage.decision_comment}`);
  }
  for (const stage of Array.isArray(docket.approval_history) ? docket.approval_history : []) {
    if (stage?.decision_comment) {
      checkerRemarks.push(`Prior Approval (${stage.status || 'HISTORY'}): ${stage.decision_comment}`);
    }
    if (stage?.comments) {
      checkerRemarks.push(`Approval Request Note: ${stage.comments}`);
    }
  }
  for (const audit of audits) {
    const remark = audit?.metadata?.comment;
    if (remark) {
      checkerRemarks.push(`Audit ${audit.action || audit.event}: ${remark}`);
    }
  }
  for (const c of comments) {
    if (c?.text) {
      checkerRemarks.push(`Comment (${c.createdByXID || 'STAFF'}): ${String(c.text).slice(0, 400)}`);
    }
  }

  const keyDocuments = buildKeyDocuments(attachments);

  return {
    docketId: docket.caseId || docket.caseNumber,
    caseNumber: docket.caseNumber || docket.caseId,
    title: docket.title || docket.caseName || docket.caseId,
    rawCategory: docket.category || docket.caseCategory || '',
    subcategory: docket.subcategory || docket.caseSubCategory || '',
    description: String(docket.description || '').slice(0, 2000),
    checklist,
    checkerRemarks: [...new Set(checkerRemarks)].slice(0, 25),
    keyDocuments,
  };
}

async function generatePrecedentBriefForDocket({
  firmId,
  docketId,
  actorXID = 'SYSTEM',
  aiClient = geminiProvider,
} = {}) {
  if (!firmId || !docketId) {
    const error = new Error('firmId and docketId are required');
    error.statusCode = 400;
    throw error;
  }

  const docket = await Case.findOne(makeDocketQuery(docketId, firmId)).lean();
  if (!docket) {
    const error = new Error('Docket not found');
    error.statusCode = 404;
    throw error;
  }

  const context = await gatherDocketStructuredContext(docket, firmId);

  // Send only structured workflow metadata (never raw confidential file bytes).
  const prompt = JSON.stringify({
    docketId: context.docketId,
    title: context.title,
    category: context.rawCategory,
    subcategory: context.subcategory,
    description: context.description,
    checklistItems: context.checklist,
    checkerRemarksAndComments: context.checkerRemarks,
    referencedFiles: context.keyDocuments.map(({ name, docType }) => ({ name, docType })),
  });

  const aiResponse = await aiClient.generateStructuredJson({
    prompt,
    systemInstruction: SYSTEM_INSTRUCTION,
    responseSchema: PRECEDENT_RESPONSE_SCHEMA,
  });

  const generated = aiResponse?.data || {};
  const normalizedCategory = normalizeCategory(
    generated.category,
    context.rawCategory,
    context.subcategory,
    context.title
  );

  const briefPayload = {
    firmId: String(firmId),
    docketId: context.docketId,
    caseNumber: context.caseNumber,
    title: String(generated.title || context.title || `Precedent: ${context.docketId}`).trim().slice(0, 300),
    category: normalizedCategory,
    summary: String(generated.summary || context.description || `Approved docket ${context.docketId}`).trim().slice(0, 3000),
    executionSteps: cleanStringList(generated.executionSteps),
    checkerLessons: cleanStringList(generated.checkerLessons),
    keyDocuments: context.keyDocuments,
    status: 'generated',
    generatedByModel: aiResponse?.model || process.env.GEMINI_MODEL || 'gemini-1.5-flash',
    updatedBy: String(actorXID || 'SYSTEM').trim().toUpperCase(),
  };

  return PrecedentBrief.findOneAndUpdate(
    { firmId: String(firmId), docketId: context.docketId },
    {
      $set: briefPayload,
      $setOnInsert: { createdBy: String(actorXID || 'SYSTEM').trim().toUpperCase() },
    },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
  ).lean();
}

/**
 * Fire-and-forget wrapper used by checker approval handlers.
 * Never throws or blocks the docket approval response.
 */
function triggerPrecedentBriefAsync({ firmId, docketId, actorXID = 'SYSTEM', aiClient = geminiProvider }) {
  if (!firmId || !docketId) return;

  setImmediate(async () => {
    try {
      if (!process.env.GEMINI_API_KEY && aiClient === geminiProvider) {
        log.warn('PRECEDENT_BRIEF_SKIPPED_NO_GEMINI_KEY', { firmId: String(firmId), docketId: String(docketId) });
        return;
      }

      const enabled = await isPrecedentBriefsEnabledForFirm(firmId);
      if (!enabled) return;

      await generatePrecedentBriefForDocket({ firmId, docketId, actorXID, aiClient });
    } catch (error) {
      log.warn('PRECEDENT_BRIEF_ASYNC_FAILED', {
        firmId: String(firmId),
        docketId: String(docketId),
        code: error?.code || null,
        message: String(error?.message || 'Generation failed').slice(0, 200),
      });
    }
  });
}

async function getPrecedentBriefByDocket({ firmId, docketId }) {
  const candidates = getCaseNumberCandidates(docketId);
  return PrecedentBrief.findOne({
    firmId: String(firmId),
    $or: [{ docketId: { $in: candidates } }, { caseNumber: { $in: candidates } }],
  }).lean();
}

async function listPrecedentBriefs({ firmId, q = '', category = '', page = 1, limit = 20 }) {
  const filter = { firmId: String(firmId) };
  if (category && category !== 'ALL' && PRECEDENT_BRIEF_CATEGORIES.includes(category)) {
    filter.category = category;
  }

  const trimmedQuery = String(q || '').trim();
  if (trimmedQuery) {
    const escaped = escapeRegExp(trimmedQuery);
    const regex = new RegExp(escaped, 'i');
    filter.$or = [
      { title: regex },
      { summary: regex },
      { docketId: regex },
      { executionSteps: regex },
      { checkerLessons: regex },
    ];
  }

  const normalizedLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const normalizedPage = Math.max(Number(page) || 1, 1);
  const skip = (normalizedPage - 1) * normalizedLimit;

  const [items, total] = await Promise.all([
    PrecedentBrief.find(filter).sort({ createdAt: -1 }).skip(skip).limit(normalizedLimit).lean(),
    PrecedentBrief.countDocuments(filter),
  ]);

  return {
    items,
    pagination: {
      page: normalizedPage,
      limit: normalizedLimit,
      total,
      pages: Math.max(Math.ceil(total / normalizedLimit), 1),
    },
  };
}

async function updatePrecedentBrief({ firmId, docketId, actorXID, updates = {} }) {
  const existing = await getPrecedentBriefByDocket({ firmId, docketId });
  if (!existing) {
    const error = new Error('Precedent brief not found for this docket');
    error.statusCode = 404;
    throw error;
  }

  const nextFields = {
    status: 'edited',
    updatedBy: String(actorXID || 'SYSTEM').trim().toUpperCase(),
  };

  if (typeof updates.title === 'string' && updates.title.trim()) {
    nextFields.title = updates.title.trim().slice(0, 300);
  }
  if (updates.category && PRECEDENT_BRIEF_CATEGORIES.includes(updates.category)) {
    nextFields.category = updates.category;
  }
  if (typeof updates.summary === 'string' && updates.summary.trim()) {
    nextFields.summary = updates.summary.trim().slice(0, 3000);
  }
  if (Array.isArray(updates.executionSteps)) {
    nextFields.executionSteps = cleanStringList(updates.executionSteps);
  }
  if (Array.isArray(updates.checkerLessons)) {
    nextFields.checkerLessons = cleanStringList(updates.checkerLessons);
  }

  return PrecedentBrief.findOneAndUpdate(
    { _id: existing._id, firmId: String(firmId) },
    { $set: nextFields },
    { new: true, runValidators: true }
  ).lean();
}

module.exports = {
  PRECEDENT_BRIEF_CATEGORIES,
  PRECEDENT_RESPONSE_SCHEMA,
  inferStatutoryCategory,
  normalizeCategory,
  buildKeyDocuments,
  isPrecedentBriefsEnabledForFirm,
  gatherDocketStructuredContext,
  generatePrecedentBriefForDocket,
  triggerPrecedentBriefAsync,
  getPrecedentBriefByDocket,
  listPrecedentBriefs,
  updatePrecedentBrief,
};
