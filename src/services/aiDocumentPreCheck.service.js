'use strict';

const { google } = require('googleapis');
const Case = require('../models/Case.model');
const Client = require('../models/Client.model');
const Firm = require('../models/Firm.model');
const FirmStorage = require('../models/FirmStorage.model');
const { decrypt } = require('./storage/services/TokenEncryption.service');
const { getStorageProvider } = require('./storage/StorageFactory');
const { googleDriveService } = require('./googleDrive.service');
const { clientProfileStorageService } = require('./clientProfileStorage.service');
const { normalizeChecklistItem } = require('./clientRequestChecklist.service');
const { generateStructuredMultimodalResponse } = require('./ai/providers/gemini.provider');
const log = require('../utils/log');

const SUPPORTED_MIME_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg']);
const MAX_PRECHECK_BYTES = 10 * 1024 * 1024;

const PRECHECK_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    status: { type: 'STRING', enum: ['VERIFIED', 'FLAGGED', 'UNREADABLE'] },
    detectedDocType: { type: 'STRING' },
    entityMatch: { type: 'BOOLEAN' },
    isSigned: { type: 'BOOLEAN', nullable: true },
    issues: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['status', 'detectedDocType', 'entityMatch', 'issues'],
};

const isGeminiConfigured = () => Boolean(String(process.env.GEMINI_API_KEY || '').trim());

const isAiVerificationEnabledForFirm = (firm) => firm?.settings?.firm?.aiVerificationEnabled !== false;

const isAiPreCheckEligible = ({ firm, mimeType }) => (
  isAiVerificationEnabledForFirm(firm)
  && isGeminiConfigured()
  && SUPPORTED_MIME_TYPES.has(String(mimeType || '').toLowerCase())
);

async function streamToBoundedBuffer(stream, maxBytes = MAX_PRECHECK_BYTES) {
  if (!stream) {
    throw new Error('EMPTY_STREAM');
  }
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      const err = new Error(`File exceeds max pre-check buffer limit (${maxBytes} bytes)`);
      err.code = 'FILE_TOO_LARGE';
      throw err;
    }
    chunks.push(buf);
  }
  const combined = Buffer.concat(chunks);
  chunks.length = 0;
  if (combined.length === 0) {
    const err = new Error('Downloaded document stream is empty');
    err.code = 'EMPTY_FILE';
    throw err;
  }
  return combined;
}

async function downloadDriveFileToMemory(firmId, driveFileId) {
  const storageRecord = await FirmStorage.findOne({ firmId }).lean();
  if (storageRecord?.encryptedAccessToken || storageRecord?.encryptedRefreshToken) {
    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_OAUTH_REDIRECT_URI } = process.env;
    const oauthClient = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_OAUTH_REDIRECT_URI);
    oauthClient.setCredentials({
      ...(storageRecord.encryptedAccessToken ? { access_token: decrypt(storageRecord.encryptedAccessToken) } : {}),
      ...(storageRecord.encryptedRefreshToken ? { refresh_token: decrypt(storageRecord.encryptedRefreshToken) } : {}),
      ...(storageRecord.tokenExpiry ? { expiry_date: new Date(storageRecord.tokenExpiry).getTime() } : {}),
    });
    const provider = getStorageProvider('google', oauthClient);
    const stream = await provider.downloadFile(driveFileId);
    return streamToBoundedBuffer(stream);
  }

  const stream = await googleDriveService.downloadFile(firmId, driveFileId);
  return streamToBoundedBuffer(stream);
}

async function resolveClientContext(firmId, caseDoc) {
  const fallbackName = String(caseDoc?.clientSnapshot?.businessName || caseDoc?.clientName || '').trim() || null;
  if (!caseDoc?.clientId) {
    return { legalName: fallbackName, pan: null, cin: null };
  }

  let client = await Client.findOne({ firmId, clientId: caseDoc.clientId, status: { $ne: 'deleted' } })
    .select('firmId clientId businessName PAN CIN mcaDossier clientFactSheet profileRef')
    .lean();

  if (!client) {
    return { legalName: fallbackName, pan: null, cin: null };
  }

  if (client.profileRef) {
    try {
      const profilePayload = await clientProfileStorageService.getClientProfile({ firmId, client });
      if (profilePayload?.profile) {
        client = clientProfileStorageService.hydrateClientWithProfile(client, profilePayload);
      }
    } catch (err) {
      log.warn('[AI_PRECHECK] Client cloud profile hydration unavailable', {
        firmId: String(firmId),
        clientId: client.clientId,
        message: err.message,
      });
    }
  }

  return {
    legalName: String(
      client.businessName || client.clientFactSheet?.basicInfo?.clientName || fallbackName || ''
    ).trim() || null,
    pan: String(
      client.PAN || client.mcaDossier?.pan || client.clientFactSheet?.basicInfo?.PAN || ''
    ).trim().toUpperCase() || null,
    cin: String(
      client.CIN || client.mcaDossier?.cin || client.clientFactSheet?.basicInfo?.CIN || ''
    ).trim().toUpperCase() || null,
  };
}

function buildPreCheckPrompt({ clientContext, checklistItem }) {
  return [
    'Verify the uploaded Indian compliance/legal document against the expected docket checklist requirement.',
    `Expected checklist item: "${checklistItem.title || 'Requested Document'}"`,
    checklistItem.description ? `Requirement description: "${checklistItem.description}"` : null,
    `Expected client legal name: "${clientContext.legalName || 'Unknown'}"`,
    `Expected client PAN: "${clientContext.pan || 'Not recorded'}"`,
    `Expected client CIN: "${clientContext.cin || 'Not recorded'}"`,
    '',
    'Evaluate carefully and return strictly JSON matching the schema:',
    '- status: "UNREADABLE" if blurry, corrupt, blank, or unreadable; "VERIFIED" if document type matches checklist requirement and entity details have no material mismatch/missing signature; otherwise "FLAGGED".',
    '- detectedDocType: short label of what the file actually is (e.g. "PAN Card", "Certificate of Incorporation", "Board Resolution", "Bank Statement", "GST Certificate", "Unknown").',
    '- entityMatch: true if legal name / PAN / CIN visible on document aligns cleanly with expected client details (or if client identifiers are not applicable/not visible without contradicting); false on clear entity/PAN/CIN mismatch.',
    '- isSigned: true if signature/stamp/DSC execution is clearly present when a form/resolution/declaration typically requires signing, false if visibly unsigned/missing required signature, or null if not applicable (e.g. PAN card / govt certificate).',
    '- issues: concise array of actionable issue strings for staff/client (empty array if status is "VERIFIED"). Never invent issues when document looks valid.',
  ].filter(Boolean).join('\n');
}

function normalizeVerificationResult(rawResult = {}) {
  const allowedStatuses = new Set(['VERIFIED', 'FLAGGED', 'UNREADABLE']);
  const candidate = String(rawResult.status || '').trim().toUpperCase();
  const status = allowedStatuses.has(candidate) ? candidate : 'FLAGGED';
  const issues = Array.isArray(rawResult.issues)
    ? rawResult.issues.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 10)
    : [];

  if (status !== 'VERIFIED' && issues.length === 0) {
    issues.push(
      status === 'UNREADABLE'
        ? 'Document could not be read clearly. Please upload a sharper PDF or image.'
        : 'Document needs manual verification against requested checklist requirements.'
    );
  }

  return {
    status,
    detectedDocType: String(rawResult.detectedDocType || '').trim().slice(0, 120) || null,
    entityMatch: typeof rawResult.entityMatch === 'boolean' ? rawResult.entityMatch : null,
    isSigned: typeof rawResult.isSigned === 'boolean' ? rawResult.isSigned : null,
    issues: status === 'VERIFIED' ? [] : issues,
    checkedAt: new Date(),
  };
}

async function persistChecklistVerification({ firmId, caseId, checklistItemId, caseFileId, aiVerification }) {
  const caseDoc = await Case.findOne({ firmId, caseId });
  if (!caseDoc || !Array.isArray(caseDoc.checklist)) return false;

  const idx = caseDoc.checklist.findIndex((item) => (
    (checklistItemId && String(item?.id || '') === String(checklistItemId))
    || (caseFileId && String(item?.uploadedAttachmentId || '') === String(caseFileId))
  ));
  if (idx < 0) return false;

  const existing = typeof caseDoc.checklist[idx]?.toObject === 'function'
    ? caseDoc.checklist[idx].toObject()
    : caseDoc.checklist[idx];

  caseDoc.checklist[idx] = normalizeChecklistItem({
    ...existing,
    aiVerification,
  }, idx);
  await caseDoc.save();
  return true;
}

async function runChecklistItemPreCheck({
  firmId,
  caseId,
  checklistItemId = null,
  caseFileId = null,
  driveFileId,
  mimeType,
}) {
  if (!firmId || !caseId || !driveFileId) {
    return { skipped: true, reason: 'missing_identifiers' };
  }

  const firm = await Firm.findById(firmId).select('settings').lean();
  if (!isAiVerificationEnabledForFirm(firm)) {
    await persistChecklistVerification({ firmId, caseId, checklistItemId, caseFileId, aiVerification: null });
    return { skipped: true, reason: 'disabled_by_firm_settings' };
  }

  if (!isGeminiConfigured()) {
    log.warn('[AI_PRECHECK] Skipping document verification because GEMINI_API_KEY is missing', { firmId: String(firmId), caseId });
    await persistChecklistVerification({ firmId, caseId, checklistItemId, caseFileId, aiVerification: null });
    return { skipped: true, reason: 'missing_api_key' };
  }

  const normalizedMime = String(mimeType || '').toLowerCase();
  if (!SUPPORTED_MIME_TYPES.has(normalizedMime)) {
    await persistChecklistVerification({
      firmId,
      caseId,
      checklistItemId,
      caseFileId,
      aiVerification: {
        status: 'UNREADABLE',
        detectedDocType: null,
        entityMatch: null,
        isSigned: null,
        issues: ['Unsupported file format for AI verification. Please verify manually.'],
        checkedAt: new Date(),
      },
    });
    return { completed: true, status: 'UNREADABLE' };
  }

  const caseDoc = await Case.findOne({ firmId, caseId })
    .select('firmId caseId clientId clientName clientSnapshot checklist')
    .lean();
  if (!caseDoc || !Array.isArray(caseDoc.checklist)) {
    return { skipped: true, reason: 'case_or_checklist_not_found' };
  }

  const checklistItem = caseDoc.checklist.find((item) => (
    (checklistItemId && String(item?.id || '') === String(checklistItemId))
    || (caseFileId && String(item?.uploadedAttachmentId || '') === String(caseFileId))
  ));
  if (!checklistItem) {
    return { skipped: true, reason: 'checklist_item_not_found' };
  }

  let fileBuffer = null;
  try {
    const clientContext = await resolveClientContext(firmId, caseDoc);
    fileBuffer = await downloadDriveFileToMemory(firmId, driveFileId);

    const prompt = buildPreCheckPrompt({ clientContext, checklistItem });
    const rawResult = await generateStructuredMultimodalResponse({
      buffer: fileBuffer,
      mimeType: normalizedMime,
      prompt,
      systemInstruction: 'You are an expert Indian CA/CS compliance document reviewer. Respond strictly with accurate JSON.',
      responseSchema: PRECHECK_RESPONSE_SCHEMA,
    });

    const verification = normalizeVerificationResult(rawResult);
    await persistChecklistVerification({
      firmId,
      caseId,
      checklistItemId: checklistItem.id,
      caseFileId,
      aiVerification: verification,
    });

    log.info('[AI_PRECHECK] Completed', {
      firmId: String(firmId),
      caseId,
      checklistItemId: checklistItem.id,
      status: verification.status,
    });

    return { completed: true, status: verification.status };
  } catch (error) {
    const isCredentialError = ['AI_API_KEY_MISSING', 'AI_INVALID_API_KEY', 'AI_BILLING_DEPLETED'].includes(error?.code);
    log.warn('[AI_PRECHECK] Document pre-check degraded gracefully', {
      firmId: String(firmId),
      caseId,
      checklistItemId: checklistItem.id,
      code: error?.code || 'PRECHECK_FAILED',
      message: error?.message,
    });

    await persistChecklistVerification({
      firmId,
      caseId,
      checklistItemId: checklistItem.id,
      caseFileId,
      aiVerification: isCredentialError
        ? null
        : {
            status: 'UNREADABLE',
            detectedDocType: null,
            entityMatch: null,
            isSigned: null,
            issues: ['Automated pre-check could not read this file cleanly. Please review manually or request a clearer copy.'],
            checkedAt: new Date(),
          },
    });

    return { completed: false, status: isCredentialError ? null : 'UNREADABLE', reason: error?.code || error?.message };
  } finally {
    // Discard reference immediately so GC can reclaim the buffer without touching disk
    fileBuffer = null;
  }
}

module.exports = {
  SUPPORTED_MIME_TYPES,
  MAX_PRECHECK_BYTES,
  PRECHECK_RESPONSE_SCHEMA,
  isGeminiConfigured,
  isAiVerificationEnabledForFirm,
  isAiPreCheckEligible,
  streamToBoundedBuffer,
  buildPreCheckPrompt,
  normalizeVerificationResult,
  runChecklistItemPreCheck,
};
