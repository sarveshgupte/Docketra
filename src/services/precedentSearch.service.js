'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const Firm = require('../models/Firm.model');
const PrecedentDocument = require('../models/PrecedentDocument.model');
const googleDriveService = require('./googleDrive.service');
const geminiFileSearch = require('./ai/geminiFileSearch.service');
const { enqueuePrecedentIndexJob } = require('../queues/precedentIndex.queue');
const { cleanupTempFile } = require('../utils/tempFile');

const NO_MATCHING_PRECEDENT_MESSAGE =
  'No matching precedent found in your firm’s indexed precedent vault for this query.';

function sanitizeFileSegment(value) {
  return String(value || 'precedent')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 64);
}

async function writeStreamToTempFile(readableStream, filenameHint) {
  const uniqueSuffix = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex');
  const tempPath = path.join(os.tmpdir(), `precedent-${uniqueSuffix}-${sanitizeFileSegment(filenameHint)}`);
  const writeStream = fs.createWriteStream(tempPath);
  await pipeline(readableStream, writeStream);
  return tempPath;
}

function buildCustomMetadataForDoc(doc) {
  return {
    statutory_domain: doc.statutoryDomain || 'General',
    doc_type: doc.docType || 'Precedent',
    drive_file_id: doc.driveFileId,
    ...(doc.fiscalYear ? { fiscal_year: doc.fiscalYear } : {}),
  };
}

async function processPrecedentIndexJob(payload = {}, deps = {}) {
  const { firmId, precedentDocumentId } = payload;
  if (!firmId || !precedentDocumentId) {
    throw new Error('firmId and precedentDocumentId are required to index a precedent');
  }

  const drive = deps.driveService || googleDriveService;
  const gemini = deps.geminiFileSearch || geminiFileSearch;
  const PrecedentModel = deps.PrecedentDocument || PrecedentDocument;
  const FirmModel = deps.Firm || Firm;

  const doc = await PrecedentModel.findOne({ _id: precedentDocumentId, firmId });
  if (!doc) {
    return { skipped: true, reason: 'PRECEDENT_NOT_FOUND' };
  }

  await PrecedentModel.updateOne(
    { _id: doc._id, firmId },
    { $set: { syncStatus: 'INDEXING', lastError: null } }
  );

  let tempFilePath = null;
  try {
    const storeId = await gemini.ensureFirmFileSearchStore(firmId);
    const firm = await FirmModel.findById(firmId).select('firmId firmSlug name aiConfig').lean();
    if (!firm) {
      throw new Error('Firm not found');
    }

    if (doc.geminiDocumentName) {
      await gemini.deleteDocumentFromFileSearchStore({
        firm,
        geminiDocumentName: doc.geminiDocumentName,
      });
    }

    let driveMeta = null;
    if (typeof drive.getFileMetadata === 'function') {
      try {
        driveMeta = await drive.getFileMetadata(firmId, doc.driveFileId);
      } catch (_metaError) {
        driveMeta = null;
      }
    }

    const downloadStream = await drive.downloadFile(firmId, doc.driveFileId);
    const effectiveTitle = driveMeta?.name || doc.title || doc.driveFileId;
    const effectiveMimeType = driveMeta?.mimeType || doc.mimeType || 'application/pdf';
    tempFilePath = await writeStreamToTempFile(downloadStream, effectiveTitle);

    const uploadResult = await gemini.uploadFileToFileSearchStore({
      firm,
      storeId,
      filePath: tempFilePath,
      displayName: doc.title || effectiveTitle,
      mimeType: effectiveMimeType,
      customMetadata: buildCustomMetadataForDoc(doc),
    });

    const updatedDoc = await PrecedentModel.findOneAndUpdate(
      { _id: doc._id, firmId },
      {
        $set: {
          geminiDocumentName: uploadResult.geminiDocumentName,
          driveWebViewLink: driveMeta?.webViewLink || doc.driveWebViewLink || null,
          mimeType: effectiveMimeType,
          driveModifiedTime: driveMeta?.modifiedTime ? new Date(driveMeta.modifiedTime) : doc.driveModifiedTime,
          syncStatus: 'INDEXED',
          lastError: null,
          indexedAt: new Date(),
        },
      },
      { new: true }
    );

    return {
      indexed: true,
      precedentDocumentId: String(doc._id),
      geminiDocumentName: uploadResult.geminiDocumentName,
      document: updatedDoc,
    };
  } catch (error) {
    await PrecedentModel.updateOne(
      { _id: doc._id, firmId },
      {
        $set: {
          syncStatus: 'FAILED',
          lastError: String(error?.message || 'Precedent indexing failed').slice(0, 500),
        },
      }
    );
    throw error;
  } finally {
    await cleanupTempFile(tempFilePath);
  }
}

async function processPrecedentDeleteJob(payload = {}, deps = {}) {
  const { firmId, geminiDocumentName } = payload;
  if (!firmId || !geminiDocumentName) {
    return { deleted: false, reason: 'MISSING_FIELDS' };
  }

  const FirmModel = deps.Firm || Firm;
  const gemini = deps.geminiFileSearch || geminiFileSearch;
  const firm = await FirmModel.findById(firmId).select('aiConfig').lean();
  if (!firm) {
    return { deleted: false, reason: 'FIRM_NOT_FOUND' };
  }

  return gemini.deleteDocumentFromFileSearchStore({ firm, geminiDocumentName });
}

function matchPrecedentForChunk(chunk, indexedDocs) {
  if (!chunk || !Array.isArray(indexedDocs) || indexedDocs.length === 0) {
    return null;
  }

  if (chunk.documentName) {
    const byGeminiDoc = indexedDocs.find((doc) => doc.geminiDocumentName === chunk.documentName);
    if (byGeminiDoc) return byGeminiDoc;
  }

  if (chunk.uri) {
    const byDriveId = indexedDocs.find((doc) => chunk.uri.includes(doc.driveFileId));
    if (byDriveId) return byDriveId;
  }

  if (chunk.title) {
    const normalizedTitle = String(chunk.title).trim().toLowerCase();
    const byTitle = indexedDocs.find(
      (doc) => String(doc.title || '').trim().toLowerCase() === normalizedTitle
    );
    if (byTitle) return byTitle;
  }

  return null;
}

function buildGroundingCitations(chunks = [], indexedDocs = []) {
  const seenKeys = new Set();
  const citations = [];

  for (const chunk of chunks) {
    const matchedDoc = matchPrecedentForChunk(chunk, indexedDocs);
    if (!matchedDoc) continue;

    const dedupeKey = String(matchedDoc._id || matchedDoc.driveFileId);
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    citations.push({
      precedentDocumentId: String(matchedDoc._id),
      title: matchedDoc.title,
      driveFileId: matchedDoc.driveFileId,
      driveWebViewLink:
        matchedDoc.driveWebViewLink ||
        `https://drive.google.com/file/d/${encodeURIComponent(matchedDoc.driveFileId)}/view`,
      statutoryDomain: matchedDoc.statutoryDomain,
      docType: matchedDoc.docType,
      fiscalYear: matchedDoc.fiscalYear || null,
      geminiDocumentName: matchedDoc.geminiDocumentName || chunk.documentName || null,
      excerpt: chunk.text ? String(chunk.text).slice(0, 320) : null,
    });
  }

  return citations;
}

async function getPrecedentVaultStatus(firmId, { status, statutoryDomain, docType } = {}, deps = {}) {
  const FirmModel = deps.Firm || Firm;
  const PrecedentModel = deps.PrecedentDocument || PrecedentDocument;

  const firm = await FirmModel.findById(firmId).select('firmId firmSlug name aiConfig storageConfig').lean();
  if (!firm) {
    const error = new Error('Firm not found');
    error.status = 404;
    throw error;
  }

  const filter = { firmId };
  if (status) filter.syncStatus = status;
  if (statutoryDomain) filter.statutoryDomain = statutoryDomain;
  if (docType) filter.docType = docType;

  const documents = await PrecedentModel.find(filter)
    .sort({ updatedAt: -1 })
    .lean();

  const statusCounts = documents.reduce(
    (acc, doc) => {
      const key = doc.syncStatus || 'PENDING';
      acc[key] = (acc[key] || 0) + 1;
      acc.total += 1;
      return acc;
    },
    { total: 0, PENDING: 0, INDEXING: 0, INDEXED: 0, FAILED: 0 }
  );

  return {
    settings: {
      geminiFileSearchStoreId: firm?.aiConfig?.geminiFileSearchStoreId || null,
      drivePrecedentFolderId: firm?.aiConfig?.drivePrecedentFolderId || null,
      precedentSearchEnabled: Boolean(firm?.aiConfig?.precedentSearchEnabled),
      storageProvider: firm?.storageConfig?.provider || null,
    },
    counts: statusCounts,
    documents,
  };
}

async function addDrivePrecedent(firmId, input = {}, actorXid = null, deps = {}) {
  const drive = deps.driveService || googleDriveService;
  const enqueue = deps.enqueueJob || enqueuePrecedentIndexJob;
  const PrecedentModel = deps.PrecedentDocument || PrecedentDocument;

  const driveFileId = String(input.driveFileId || '').trim();
  if (!driveFileId) {
    const error = new Error('driveFileId is required');
    error.status = 400;
    throw error;
  }

  let driveMeta = null;
  if ((!input.title || !input.driveWebViewLink) && typeof drive.getFileMetadata === 'function') {
    try {
      driveMeta = await drive.getFileMetadata(firmId, driveFileId);
    } catch (_error) {
      driveMeta = null;
    }
  }

  const doc = await PrecedentModel.findOneAndUpdate(
    { firmId, driveFileId },
    {
      $set: {
        title: String(input.title || driveMeta?.name || driveFileId).trim(),
        driveWebViewLink:
          input.driveWebViewLink ||
          driveMeta?.webViewLink ||
          `https://drive.google.com/file/d/${encodeURIComponent(driveFileId)}/view`,
        mimeType: input.mimeType || driveMeta?.mimeType || 'application/pdf',
        statutoryDomain: String(input.statutoryDomain || 'General').trim(),
        docType: String(input.docType || 'Precedent').trim(),
        fiscalYear: input.fiscalYear ? String(input.fiscalYear).trim() : null,
        driveModifiedTime: driveMeta?.modifiedTime ? new Date(driveMeta.modifiedTime) : null,
        syncStatus: 'PENDING',
        lastError: null,
        ...(actorXid ? { createdByXid: actorXid } : {}),
      },
    },
    { upsert: true, new: true, runValidators: true }
  );

  const enqueueResult = await enqueue({
    firmId: String(firmId),
    precedentDocumentId: String(doc._id),
    action: 'index',
  });

  return {
    document: doc,
    queued: Boolean(enqueueResult?.queued),
    jobId: enqueueResult?.jobId || null,
    queueUnavailable: !enqueueResult?.queued && enqueueResult?.error?.message === 'REDIS_UNAVAILABLE',
  };
}

async function uploadAndAddPrecedent(firmId, file, metadata = {}, actorXid = null, deps = {}) {
  if (!file) {
    const error = new Error('A precedent file is required');
    error.status = 400;
    throw error;
  }

  const drive = deps.driveService || googleDriveService;
  try {
    const folder = await drive.ensurePrecedentFolder(firmId);
    const stream = file.path ? fs.createReadStream(file.path) : undefined;
    const uploaded = await drive.uploadFile(
      firmId,
      {
        originalname: file.originalname,
        mimetype: file.mimetype,
        buffer: file.buffer,
        stream,
      },
      folder.folderId
    );

    return await addDrivePrecedent(
      firmId,
      {
        driveFileId: uploaded.id,
        driveWebViewLink: uploaded.webViewLink,
        title: metadata.title || uploaded.name || file.originalname,
        mimeType: uploaded.mimeType || file.mimetype,
        statutoryDomain: metadata.statutoryDomain,
        docType: metadata.docType,
        fiscalYear: metadata.fiscalYear,
      },
      actorXid,
      deps
    );
  } finally {
    if (file.path) {
      await cleanupTempFile(file.path);
    }
  }
}

async function syncPrecedentFolder(firmId, actorXid = null, deps = {}) {
  const drive = deps.driveService || googleDriveService;
  const gemini = deps.geminiFileSearch || geminiFileSearch;
  const enqueue = deps.enqueueJob || enqueuePrecedentIndexJob;
  const PrecedentModel = deps.PrecedentDocument || PrecedentDocument;
  const FirmModel = deps.Firm || Firm;

  const { folderId } = await drive.ensurePrecedentFolder(firmId);
  const driveFiles = await drive.listFolderFiles(firmId, folderId);
  const existingDocs = await PrecedentModel.find({ firmId });
  const existingByDriveId = new Map(existingDocs.map((doc) => [doc.driveFileId, doc]));
  const activeDriveIds = new Set(driveFiles.map((file) => file.id));

  let enqueuedCount = 0;
  let unchangedCount = 0;
  let removedCount = 0;

  for (const file of driveFiles) {
    const existing = existingByDriveId.get(file.id);
    const driveModifiedMs = file.modifiedTime ? new Date(file.modifiedTime).getTime() : 0;
    const storedModifiedMs = existing?.driveModifiedTime ? new Date(existing.driveModifiedTime).getTime() : 0;
    const needsIndex =
      !existing ||
      existing.syncStatus === 'FAILED' ||
      existing.syncStatus === 'PENDING' ||
      (driveModifiedMs > 0 && driveModifiedMs > storedModifiedMs);

    if (!needsIndex) {
      unchangedCount += 1;
      continue;
    }

    const updated = await PrecedentModel.findOneAndUpdate(
      { firmId, driveFileId: file.id },
      {
        $set: {
          title: existing?.title || file.name,
          driveWebViewLink: file.webViewLink || existing?.driveWebViewLink || null,
          mimeType: file.mimeType || existing?.mimeType || 'application/pdf',
          driveModifiedTime: file.modifiedTime ? new Date(file.modifiedTime) : null,
          syncStatus: 'PENDING',
          lastError: null,
          ...(actorXid && !existing?.createdByXid ? { createdByXid: actorXid } : {}),
        },
        $setOnInsert: {
          statutoryDomain: 'General',
          docType: 'Precedent',
        },
      },
      { upsert: true, new: true }
    );

    const jobResult = await enqueue({
      firmId: String(firmId),
      precedentDocumentId: String(updated._id),
      action: 'index',
    });
    if (jobResult?.queued) {
      enqueuedCount += 1;
    }
  }

  const firm = await FirmModel.findById(firmId).select('aiConfig').lean();
  for (const doc of existingDocs) {
    if (activeDriveIds.has(doc.driveFileId)) continue;
    if (doc.geminiDocumentName && firm) {
      try {
        await gemini.deleteDocumentFromFileSearchStore({
          firm,
          geminiDocumentName: doc.geminiDocumentName,
        });
      } catch (_err) {
        await enqueue({
          firmId: String(firmId),
          geminiDocumentName: doc.geminiDocumentName,
          action: 'delete',
        });
      }
    }
    await PrecedentModel.deleteOne({ _id: doc._id, firmId });
    removedCount += 1;
  }

  return {
    folderId,
    scannedFiles: driveFiles.length,
    enqueuedCount,
    unchangedCount,
    removedCount,
  };
}

async function reindexPrecedentDocument(firmId, documentId, deps = {}) {
  const PrecedentModel = deps.PrecedentDocument || PrecedentDocument;
  const enqueue = deps.enqueueJob || enqueuePrecedentIndexJob;

  const doc = await PrecedentModel.findOneAndUpdate(
    { _id: documentId, firmId },
    { $set: { syncStatus: 'PENDING', lastError: null } },
    { new: true }
  );

  if (!doc) {
    const error = new Error('Precedent document not found');
    error.status = 404;
    throw error;
  }

  const enqueueResult = await enqueue({
    firmId: String(firmId),
    precedentDocumentId: String(doc._id),
    action: 'index',
  });

  return {
    document: doc,
    queued: Boolean(enqueueResult?.queued),
    jobId: enqueueResult?.jobId || null,
  };
}

async function removePrecedentDocument(firmId, documentId, deps = {}) {
  const PrecedentModel = deps.PrecedentDocument || PrecedentDocument;
  const FirmModel = deps.Firm || Firm;
  const gemini = deps.geminiFileSearch || geminiFileSearch;
  const enqueue = deps.enqueueJob || enqueuePrecedentIndexJob;

  const doc = await PrecedentModel.findOne({ _id: documentId, firmId });
  if (!doc) {
    const error = new Error('Precedent document not found');
    error.status = 404;
    throw error;
  }

  if (doc.geminiDocumentName) {
    const firm = await FirmModel.findById(firmId).select('aiConfig').lean();
    try {
      await gemini.deleteDocumentFromFileSearchStore({
        firm,
        geminiDocumentName: doc.geminiDocumentName,
      });
    } catch (_error) {
      await enqueue({
        firmId: String(firmId),
        geminiDocumentName: doc.geminiDocumentName,
        action: 'delete',
      });
    }
  }

  await PrecedentModel.deleteOne({ _id: doc._id, firmId });
  return { deleted: true, precedentDocumentId: String(doc._id) };
}

async function askPrecedents(firmId, { query, statutoryDomain, docType } = {}, deps = {}) {
  const FirmModel = deps.Firm || Firm;
  const PrecedentModel = deps.PrecedentDocument || PrecedentDocument;
  const gemini = deps.geminiFileSearch || geminiFileSearch;

  const trimmedQuery = String(query || '').trim();
  if (!trimmedQuery) {
    const error = new Error('Search query is required');
    error.status = 400;
    throw error;
  }

  const firm = await FirmModel.findById(firmId).select('firmId firmSlug name aiConfig').lean();
  if (!firm) {
    const error = new Error('Firm not found');
    error.status = 404;
    throw error;
  }

  const storeId = firm?.aiConfig?.geminiFileSearchStoreId;
  if (!storeId) {
    return {
      grounded: false,
      answer: NO_MATCHING_PRECEDENT_MESSAGE,
      citations: [],
      metadataFilterApplied: null,
      model: gemini.DEFAULT_PRECEDENT_MODEL,
      storeConfigured: false,
    };
  }

  const metadataFilter = gemini.buildMetadataFilterExpression({ statutoryDomain, docType });
  const response = await gemini.askFileSearchStore({
    firm,
    query: trimmedQuery,
    metadataFilter,
  });

  const indexedDocs = await PrecedentModel.find({ firmId, syncStatus: 'INDEXED' })
    .select('title driveFileId driveWebViewLink statutoryDomain docType fiscalYear geminiDocumentName')
    .lean();

  const citations = buildGroundingCitations(response.chunks, indexedDocs);
  const grounded = citations.length > 0 && Boolean(response.answer);

  return {
    grounded,
    answer: grounded ? response.answer : NO_MATCHING_PRECEDENT_MESSAGE,
    citations,
    metadataFilterApplied: metadataFilter || null,
    model: response.model,
    storeConfigured: true,
  };
}

async function updatePrecedentSettings(firmId, updates = {}, deps = {}) {
  const FirmModel = deps.Firm || Firm;
  const drive = deps.driveService || googleDriveService;
  const gemini = deps.geminiFileSearch || geminiFileSearch;

  const setUpdates = {};
  if (typeof updates.precedentSearchEnabled === 'boolean') {
    setUpdates['aiConfig.precedentSearchEnabled'] = updates.precedentSearchEnabled;
  }
  if (Object.prototype.hasOwnProperty.call(updates, 'drivePrecedentFolderId')) {
    setUpdates['aiConfig.drivePrecedentFolderId'] = updates.drivePrecedentFolderId
      ? String(updates.drivePrecedentFolderId).trim()
      : null;
  }

  if (Object.keys(setUpdates).length > 0) {
    await FirmModel.updateOne({ _id: firmId }, { $set: setUpdates });
  }

  if (updates.provisionStore) {
    await gemini.ensureFirmFileSearchStore(firmId);
  }
  if (updates.ensureDriveFolder) {
    await drive.ensurePrecedentFolder(firmId);
  }

  const firm = await FirmModel.findById(firmId).select('aiConfig').lean();
  return {
    geminiFileSearchStoreId: firm?.aiConfig?.geminiFileSearchStoreId || null,
    drivePrecedentFolderId: firm?.aiConfig?.drivePrecedentFolderId || null,
    precedentSearchEnabled: Boolean(firm?.aiConfig?.precedentSearchEnabled),
  };
}

module.exports = {
  NO_MATCHING_PRECEDENT_MESSAGE,
  buildCustomMetadataForDoc,
  buildGroundingCitations,
  processPrecedentIndexJob,
  processPrecedentDeleteJob,
  getPrecedentVaultStatus,
  addDrivePrecedent,
  uploadAndAddPrecedent,
  syncPrecedentFolder,
  reindexPrecedentDocument,
  removePrecedentDocument,
  askPrecedents,
  updatePrecedentSettings,
};
