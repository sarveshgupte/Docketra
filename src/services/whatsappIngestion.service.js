const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const log = require('../utils/log');
const { cleanupTempFile } = require('../utils/tempFile');

const MAX_WHATSAPP_MEDIA_BYTES = 10 * 1024 * 1024;
const inFlightDedupeKeys = new Set();

/**
 * Normalizes any Indian/international phone number into standard comparison formats:
 * - 12-digit format with country code: '919820012345'
 * - 10-digit local format: '9820012345'
 */
function normalizePhoneNumber(rawPhone) {
  if (!rawPhone) return { full: '', local: '' };
  const digits = String(rawPhone).replace(/\D/g, '');
  if (!digits) return { full: '', local: '' };

  let full = digits;
  let local = digits;

  if (digits.length === 10) {
    full = `91${digits}`;
    local = digits;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    full = `91${digits.slice(1)}`;
    local = digits.slice(1);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    full = digits;
    local = digits.slice(2);
  } else if (digits.length > 10) {
    local = digits.slice(-10);
  }

  return { full, local };
}

/**
 * Verifies Meta's GET verification handshake:
 * hub.mode === 'subscribe'
 * hub.verify_token === WHATSAPP_VERIFY_TOKEN
 */
function verifyWebhookHandshake({ mode, token, challenge, expectedToken }) {
  const secretToken = expectedToken || process.env.WHATSAPP_VERIFY_TOKEN;
  if (!secretToken) {
    log.warn('WHATSAPP_HANDSHAKE_FAILED_NO_SECRET_TOKEN');
    return { valid: false, challenge: null };
  }
  if (mode === 'subscribe' && token === secretToken) {
    return { valid: true, challenge };
  }
  return { valid: false, challenge: null };
}

/**
 * Verifies Meta's HMAC-SHA256 signature on POST webhooks (X-Hub-Signature-256).
 */
function verifySignature({ rawBody, signatureHeader, appSecret }) {
  const secret = appSecret || process.env.WHATSAPP_APP_SECRET;
  if (!secret) {
    log.warn('WHATSAPP_SIGNATURE_VERIFY_FAILED_NO_SECRET');
    return false;
  }
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }

  const expectedSignature = signatureHeader.slice(7);
  const hmac = crypto.createHmac('sha256', secret);
  const bodyBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody), 'utf8');
  hmac.update(bodyBuffer);
  const calculatedSignature = hmac.digest('hex');

  try {
    return crypto.timingSafeEqual(
      Buffer.from(calculatedSignature, 'utf8'),
      Buffer.from(expectedSignature, 'utf8')
    );
  } catch (_e) {
    return false;
  }
}

/**
 * Parses and extracts incoming media messages (documents, images, audio) from Meta Cloud API payload.
 */
function extractIncomingMedia(payload) {
  const items = [];
  if (!payload || !payload.entry || !Array.isArray(payload.entry)) {
    return items;
  }

  for (const entry of payload.entry) {
    if (!entry.changes || !Array.isArray(entry.changes)) continue;

    for (const change of entry.changes) {
      const value = change.value;
      if (!value || !value.messages || !Array.isArray(value.messages)) continue;

      const contactName = value.contacts?.[0]?.profile?.name || null;
      const businessPhoneNumberId = value.metadata?.phone_number_id || null;

      for (const msg of value.messages) {
        const senderPhone = msg.from;
        const msgId = msg.id;
        const timestamp = msg.timestamp ? new Date(Number(msg.timestamp) * 1000) : new Date();
        const type = msg.type;

        let mediaData = null;
        let caption = '';

        if (type === 'document' && msg.document) {
          mediaData = {
            id: msg.document.id,
            filename: msg.document.filename || `Document_${msg.document.id}.pdf`,
            mimeType: msg.document.mime_type || 'application/pdf',
            sha256: msg.document.sha256 || null,
          };
          caption = msg.document.caption || '';
        } else if (type === 'image' && msg.image) {
          mediaData = {
            id: msg.image.id,
            filename: `Image_${msg.image.id}.jpg`,
            mimeType: msg.image.mime_type || 'image/jpeg',
            sha256: msg.image.sha256 || null,
          };
          caption = msg.image.caption || '';
        } else if (type === 'text' && msg.text) {
          caption = msg.text.body || '';
        }

        items.push({
          msgId,
          senderPhone,
          contactName,
          businessPhoneNumberId,
          timestamp,
          type,
          mediaData,
          caption,
        });
      }
    }
  }

  return items;
}

/**
 * Formats a clean, polite WhatsApp confirmation message for the client.
 */
function buildConfirmationMessage({ clientName, docketTitle, fileName, firmName }) {
  const greeting = clientName ? `Namaste ${clientName},` : 'Namaste,';
  const fileText = fileName ? `*${fileName}*` : 'your document';
  const matterText = docketTitle ? `*${docketTitle}*` : 'your active compliance matter';
  const firmSignoff = firmName ? `\n\nRegards,\n*${firmName}*` : '';

  return `${greeting}\n\n✓ Received ${fileText}.\nIt has been securely uploaded and filed under ${matterText} in the firm's Google Drive archive.${firmSignoff}`;
}

/**
 * Dispatches an outbound WhatsApp notification using Meta Cloud API.
 */
async function sendWhatsAppMessage({ to, text, phoneNumberId, accessToken }) {
  const token = accessToken || process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!token || !phoneId) {
    log.info('WHATSAPP_OUTBOUND_SKIPPED_NO_CREDENTIALS', { to, textSnippet: text.slice(0, 50) });
    return { success: false, reason: 'MISSING_WHATSAPP_CREDENTIALS' };
  }

  const cleanPhone = String(to).replace(/\D/g, '');
  const url = `https://graph.facebook.com/v19.0/${phoneId}/messages`;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: cleanPhone,
        type: 'text',
        text: { body: text },
      }),
    });

    const data = await response.json();
    return { success: response.ok, data };
  } catch (error) {
    log.error('WHATSAPP_OUTBOUND_FAILED', { error: error.message, to });
    return { success: false, error: error.message };
  }
}

/**
 * Matches client and active docket based on sender phone and optional caption text.
 */
async function resolveClientAndDocket({ senderPhone, caption = '', firmId = null }) {
  const { full, local } = normalizePhoneNumber(senderPhone);
  if (!full) return { client: null, targetCase: null, allOpenCases: [] };

  const Client = require('../models/Client.model');
  const Case = require('../models/Case.model');

  const query = {
    $or: [
      { primaryContactNumber: { $in: [full, local] } },
      { secondaryContactNumber: { $in: [full, local] } },
      { phone: { $in: [full, local] } },
      { 'contacts.phone': { $in: [full, local] } },
    ],
    status: { $ne: 'deleted' },
  };

  if (firmId) {
    query.firmId = firmId;
  }

  let client = null;
  if (firmId) {
    client = await Client.findOne(query).select('clientId firmId name businessEmail primaryContactNumber');
  } else {
    // Defend against ambiguous cross-tenant resolution if the phone number exists in multiple firms
    const candidateClients = await Client.find(query).select('clientId firmId name businessEmail primaryContactNumber').limit(2);
    if (candidateClients.length > 1) {
      log.warn('WHATSAPP_INGESTION_AMBIGUOUS_MULTI_TENANT_PHONE', {
        matchCount: candidateClients.length,
        senderPhone,
      });
      return { client: null, targetCase: null, allOpenCases: [] };
    }
    client = candidateClients[0] || null;
  }

  if (!client) {
    return { client: null, targetCase: null, allOpenCases: [] };
  }

  // Look for docket ID or number inside caption (e.g. #DOK-104 or 104)
  const caseQuery = {
    firmId: client.firmId,
    clientId: client.clientId,
    status: { $in: ['OPEN', 'PENDING', 'IN_PROGRESS', 'DRAFT'] },
  };

  const openCases = await Case.find(caseQuery).sort({ updatedAt: -1 }).limit(5);

  let targetCase = null;
  if (caption) {
    const docketMatch = caption.match(/(?:#?DOK-?|case\s*#?|docket\s*#?)(\d+)/i);
    if (docketMatch) {
      const parsedNumber = docketMatch[1];
      targetCase = openCases.find((c) => String(c.caseNumber || c.caseId).includes(parsedNumber)) || null;
    }
  }

  if (!targetCase && openCases.length === 1) {
    targetCase = openCases[0];
  } else if (!targetCase && openCases.length > 0) {
    // Default to most recently active docket
    targetCase = openCases[0];
  }

  return { client, targetCase, allOpenCases: openCases };
}

/**
 * Downloads inbound WhatsApp media binary via Meta Cloud API to a firm-scoped temp file.
 * Returns { localPath, originalName, mimeType, size, checksum }.
 */
async function downloadWhatsAppMedia({
  mediaId,
  filename,
  mimeType,
  firmId,
  accessToken,
  maxBytes = MAX_WHATSAPP_MEDIA_BYTES,
  fetchImpl = fetch,
}) {
  const token = accessToken || process.env.WHATSAPP_ACCESS_TOKEN;
  if (!mediaId) {
    throw new Error('WhatsApp mediaId is required');
  }
  if (!token) {
    throw new Error('MISSING_WHATSAPP_CREDENTIALS');
  }

  const headers = { Authorization: `Bearer ${token}` };
  const metaResponse = await fetchImpl(
    `https://graph.facebook.com/v19.0/${encodeURIComponent(mediaId)}`,
    { method: 'GET', headers, signal: AbortSignal.timeout(10000) }
  );
  if (!metaResponse.ok) {
    throw new Error(`Meta media lookup failed (${metaResponse.status})`);
  }

  const meta = await metaResponse.json();
  if (!meta || !meta.url) {
    throw new Error('Meta media lookup returned no download URL');
  }

  const binaryResponse = await fetchImpl(meta.url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(30000),
  });
  if (!binaryResponse.ok) {
    throw new Error(`Meta media download failed (${binaryResponse.status})`);
  }

  const arrayBuffer = await binaryResponse.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.length === 0) {
    throw new Error('Downloaded WhatsApp media file is empty');
  }
  if (buffer.length > maxBytes) {
    throw new Error(`Downloaded WhatsApp media exceeds max size of ${maxBytes} bytes`);
  }

  const resolvedName = path.basename(String(filename || `WhatsApp_${mediaId}`)).replace(/[^\w.\-() ]+/g, '_') || `WhatsApp_${mediaId}`;
  const firmSegment = String(firmId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
  const tmpDir = path.join(__dirname, '../../uploads/tmp', firmSegment);
  await fs.mkdir(tmpDir, { recursive: true });

  const localPath = path.join(tmpDir, `wa-${Date.now()}-${crypto.randomUUID()}-${resolvedName}`);
  await fs.writeFile(localPath, buffer);

  const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    localPath,
    originalName: resolvedName,
    mimeType: meta.mime_type || mimeType || 'application/octet-stream',
    size: buffer.length,
    checksum,
  };
}

/**
 * Resolves the docket attachment folder ID in the firm's storage provider when configured.
 */
async function resolveTargetFolderId({ firmId, targetCase, cfsDriveService, StorageProviderFactory, Case }) {
  try {
    if (await cfsDriveService.validateCFSMetadata(targetCase.drive)) {
      return cfsDriveService.getFolderIdForFileType(targetCase.drive, 'attachment') || null;
    }

    const provider = await StorageProviderFactory.getProvider(firmId);
    const folderIds = await cfsDriveService.createCFSFolderStructure(
      String(firmId),
      targetCase.caseId || targetCase.caseNumber,
      provider
    );
    targetCase.drive = folderIds;
    await Case.updateOne(
      { _id: targetCase._id, firmId: targetCase.firmId },
      { $set: { drive: folderIds } }
    );
    return cfsDriveService.getFolderIdForFileType(folderIds, 'attachment') || null;
  } catch (err) {
    log.warn('WHATSAPP_INGESTION_FOLDER_UNAVAILABLE', {
      firmId: String(firmId),
      caseId: targetCase.caseId || targetCase.caseNumber,
      error: err.message,
    });
    return null;
  }
}

/**
 * Complete processor for an incoming WhatsApp media item:
 * Resolves client -> deduplicates -> downloads media -> stages CaseFile & storage upload -> logs audit -> sends confirmation.
 */
async function processIncomingMediaItem(item, options = {}) {
  const { senderPhone, mediaData, caption, contactName, msgId } = item;
  if (!mediaData) {
    return { success: false, reason: 'NO_MEDIA_ATTACHMENT' };
  }

  const resolveFn = options.resolveClientAndDocket || resolveClientAndDocket;
  const { client, targetCase } = await resolveFn({
    senderPhone,
    caption,
    firmId: options.firmId || null,
  });

  if (!client || !targetCase) {
    log.info('WHATSAPP_INGESTION_UNMATCHED', { senderPhone, contactName, mediaName: mediaData.filename });
    return {
      success: true,
      status: 'UNMATCHED_CLIENT_OR_DOCKET',
      senderPhone,
      fileName: mediaData.filename,
    };
  }

  const CaseFile = options.CaseFile || require('../models/CaseFile.model');
  const Comment = options.Comment || require('../models/Comment.model');
  const Case = options.Case || require('../models/Case.model');
  const cfsDriveService = options.cfsDriveService || require('./cfsDrive.service');
  const { StorageProviderFactory } = options.StorageProviderFactoryModule || require('./storage/StorageProviderFactory');
  const { enqueueStorageJob, JOB_TYPES } = options.storageQueue || require('../queues/storage.queue');

  const externalMessageId = msgId ? String(msgId) : (mediaData.id ? String(mediaData.id) : null);
  const dedupKey = externalMessageId ? `${String(client.firmId)}:${externalMessageId}` : null;

  if (dedupKey && inFlightDedupeKeys.has(dedupKey)) {
    return { success: true, status: 'DUPLICATE_SKIPPED', externalMessageId };
  }
  if (dedupKey) {
    inFlightDedupeKeys.add(dedupKey);
  }

  let downloaded = null;
  try {
    const dedupClauses = [
      ...(externalMessageId ? [{ externalMessageId }] : []),
      ...(mediaData.id ? [{ whatsAppMediaId: String(mediaData.id) }] : []),
    ];
    if (dedupClauses.length > 0) {
      const existing = await CaseFile.findOne({
        firmId: client.firmId,
        $or: dedupClauses,
      }).select('_id').lean();
      if (existing) {
        log.info('WHATSAPP_INGESTION_DUPLICATE_SKIPPED', {
          firmId: String(client.firmId),
          externalMessageId,
          whatsAppMediaId: mediaData.id,
        });
        return {
          success: true,
          status: 'DUPLICATE_SKIPPED',
          fileId: existing._id,
          externalMessageId,
        };
      }
    }

    const downloadFn = options.downloadWhatsAppMedia || downloadWhatsAppMedia;
    try {
      downloaded = await downloadFn({
        mediaId: mediaData.id,
        filename: mediaData.filename,
        mimeType: mediaData.mimeType,
        firmId: client.firmId,
        accessToken: options.accessToken,
        fetchImpl: options.fetchImpl,
      });
    } catch (downloadErr) {
      log.error('WHATSAPP_INGESTION_MEDIA_DOWNLOAD_FAILED', {
        firmId: String(client.firmId),
        mediaId: mediaData.id,
        error: downloadErr.message,
      });
      return {
        success: false,
        status: 'MEDIA_DOWNLOAD_FAILED',
        reason: downloadErr.message,
      };
    }

    const caseIdentifier = targetCase.caseId || targetCase.caseNumber;
    const targetFolderId = await resolveTargetFolderId({
      firmId: client.firmId,
      targetCase,
      cfsDriveService,
      StorageProviderFactory,
      Case,
    });

    let caseFile;
    try {
      caseFile = await CaseFile.create({
        firmId: client.firmId,
        caseId: caseIdentifier,
        clientId: client.clientId,
        localPath: downloaded.localPath,
        originalName: downloaded.originalName,
        mimeType: downloaded.mimeType,
        size: downloaded.size,
        checksum: downloaded.checksum,
        targetFolderId,
        uploadStatus: 'pending',
        source: 'whatsapp_intake',
        description: caption ? String(caption).trim() : `WhatsApp document from ${contactName || client.name}`,
        createdBy: 'system@docketshq.com',
        createdByXID: 'CLIENT',
        createdByName: `${contactName || client.name} (WhatsApp)`,
        ...(externalMessageId ? { externalMessageId } : {}),
        ...(mediaData.id ? { whatsAppMediaId: String(mediaData.id) } : {}),
      });
    } catch (createErr) {
      await cleanupTempFile(downloaded.localPath);
      downloaded = null;
      if (createErr && createErr.code === 11000) {
        log.info('WHATSAPP_INGESTION_DUPLICATE_SKIPPED', {
          firmId: String(client.firmId),
          externalMessageId,
          whatsAppMediaId: mediaData.id,
        });
        return {
          success: true,
          status: 'DUPLICATE_SKIPPED',
          externalMessageId,
        };
      }
      throw createErr;
    }

    let queuedUpload = false;
    if (targetFolderId) {
      const enqueued = await enqueueStorageJob(JOB_TYPES.UPLOAD_FILE, {
        firmId: String(client.firmId),
        provider: 'google',
        caseId: caseIdentifier,
        folderId: targetFolderId,
        fileId: caseFile._id,
      });
      queuedUpload = Boolean(enqueued);
    }

    await Comment.create({
      caseId: caseIdentifier,
      firmId: String(client.firmId),
      text: `[WhatsApp Auto-Ingestion] Received file "${downloaded.originalName}" from ${contactName || client.name} (${senderPhone}). Queued for docket archive.`,
      createdBy: 'system@docketshq.com',
      createdByXID: 'CLIENT',
      createdByName: 'Docketra WhatsApp Bridge',
    });

    const confirmationText = buildConfirmationMessage({
      clientName: contactName || client.name,
      docketTitle: targetCase.title || `Docket #${targetCase.caseNumber || targetCase.caseId}`,
      fileName: downloaded.originalName,
      firmName: options.firmName || 'Your Compliance Firm',
    });

    const sendReplyFn = options.sendWhatsAppMessage || sendWhatsAppMessage;
    await sendReplyFn({
      to: senderPhone,
      text: confirmationText,
      phoneNumberId: item.businessPhoneNumberId,
    });

    return {
      success: true,
      status: 'AUTO_FILED',
      fileId: caseFile._id,
      fileSize: downloaded.size,
      queuedUpload,
      caseId: caseIdentifier,
      clientId: client.clientId,
    };
  } finally {
    if (dedupKey) {
      inFlightDedupeKeys.delete(dedupKey);
    }
  }
}

module.exports = {
  normalizePhoneNumber,
  verifyWebhookHandshake,
  verifySignature,
  extractIncomingMedia,
  buildConfirmationMessage,
  sendWhatsAppMessage,
  downloadWhatsAppMedia,
  resolveTargetFolderId,
  resolveClientAndDocket,
  processIncomingMediaItem,
};
