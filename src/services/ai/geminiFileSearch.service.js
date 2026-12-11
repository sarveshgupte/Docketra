'use strict';

const fs = require('fs');
const Firm = require('../../models/Firm.model');
const { decrypt } = require('../../utils/encryption');
const { redactProviderErrorBody, buildGenerateContentUrl } = require('./providers/gemini.provider');

const GEMINI_API_BASE_V1BETA = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_UPLOAD_BASE_V1BETA = 'https://generativelanguage.googleapis.com/upload/v1beta';
const DEFAULT_EMBEDDING_MODEL = 'models/gemini-embedding-2';
const DEFAULT_PRECEDENT_MODEL = process.env.GEMINI_PRECEDENT_MODEL || process.env.GEMINI_MODEL || 'gemini-4-hydrogen';
const DEFAULT_POLL_INTERVAL_MS = 1500;
const MAX_OPERATION_POLLS = 40;

function buildServiceError(code, message, status = 400, details = null) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  if (details) error.details = details;
  return error;
}

function getFetch(fetchImpl) {
  const fn = fetchImpl || global.fetch;
  if (typeof fn !== 'function') {
    throw buildServiceError('GEMINI_FETCH_UNAVAILABLE', 'HTTP fetch implementation is unavailable', 500);
  }
  return fn;
}

function resolveGeminiApiKey(firm) {
  const aiConfig = firm?.aiConfig || {};
  const provider = String(aiConfig.provider || '').toLowerCase();
  const credentialProvider = String(aiConfig.credentialProvider || '').toLowerCase();
  const usesFirmGeminiKey = Boolean(aiConfig.apiKey)
    && (provider === 'gemini' || credentialProvider === 'gemini');

  if (usesFirmGeminiKey) {
    try {
      const decrypted = decrypt(aiConfig.apiKey);
      if (decrypted) return decrypted;
    } catch (_error) {
      // Fall back to environment key if stored value cannot be decrypted cleanly.
    }
  }

  const envKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (envKey) return envKey;

  throw buildServiceError(
    'GEMINI_API_KEY_NOT_CONFIGURED',
    'Gemini API key is not configured for Precedent Search',
    400
  );
}

async function parseGeminiErrorResponse(response, apiKey) {
  const rawBody = await response.text();
  const safeDetails = redactProviderErrorBody(rawBody, { apiKey });
  throw buildServiceError(
    response.status === 401 || response.status === 403 ? 'GEMINI_UNAUTHORIZED' : 'GEMINI_FILE_SEARCH_ERROR',
    `Gemini File Search request failed (HTTP ${response.status})`,
    response.status >= 400 && response.status < 600 ? response.status : 502,
    safeDetails
  );
}

function normalizeCustomMetadata(metadata = {}) {
  const entries = [];
  for (const [key, value] of Object.entries(metadata || {})) {
    if (value === null || value === undefined) continue;
    const str = String(value).trim();
    if (!str) continue;
    entries.push({ key, stringValue: str });
  }
  return entries;
}

function buildResourceUrl(baseUrl, resourcePath) {
  const normalized = String(resourcePath || '').replace(/^\/+/, '');
  return `${baseUrl}/${normalized}`;
}

async function ensureFirmFileSearchStore(firmId, options = {}) {
  const fetchFn = getFetch(options.fetchImpl);
  const firm = await Firm.findById(firmId).select('firmId firmSlug name aiConfig').lean();
  if (!firm) {
    throw buildServiceError('FIRM_NOT_FOUND', 'Firm not found', 404);
  }

  const existingStoreId = firm?.aiConfig?.geminiFileSearchStoreId;
  if (existingStoreId) {
    return existingStoreId;
  }

  const apiKey = resolveGeminiApiKey(firm);
  const response = await fetchFn(`${GEMINI_API_BASE_V1BETA}/fileSearchStores`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      displayName: `firm-${firm.firmId || String(firm._id)}-precedents`,
      embeddingModel: DEFAULT_EMBEDDING_MODEL,
    }),
  });

  if (!response.ok) {
    await parseGeminiErrorResponse(response, apiKey);
  }

  const createdStore = await response.json();
  const storeName = createdStore?.name;
  if (!storeName) {
    throw buildServiceError('GEMINI_STORE_CREATE_FAILED', 'Gemini did not return a File Search store name', 502);
  }

  const updated = await Firm.findOneAndUpdate(
    {
      _id: firm._id,
      $or: [
        { 'aiConfig.geminiFileSearchStoreId': null },
        { 'aiConfig.geminiFileSearchStoreId': { $exists: false } },
      ],
    },
    {
      $set: {
        'aiConfig.geminiFileSearchStoreId': storeName,
        'aiConfig.precedentSearchEnabled': true,
      },
    },
    { new: true }
  ).select('aiConfig').lean();

  if (updated?.aiConfig?.geminiFileSearchStoreId) {
    return updated.aiConfig.geminiFileSearchStoreId;
  }

  const refreshed = await Firm.findById(firm._id).select('aiConfig').lean();
  return refreshed?.aiConfig?.geminiFileSearchStoreId || storeName;
}

async function pollOperationUntilDone(operation, apiKey, options = {}) {
  const fetchFn = getFetch(options.fetchImpl);
  const pollIntervalMs = Number.isFinite(options.pollIntervalMs)
    ? options.pollIntervalMs
    : DEFAULT_POLL_INTERVAL_MS;
  const maxPolls = Number.isFinite(options.maxPolls) ? options.maxPolls : MAX_OPERATION_POLLS;

  let current = operation;
  let attempts = 0;

  while (current && !current.done) {
    if (attempts >= maxPolls) {
      throw buildServiceError(
        'GEMINI_INDEX_TIMEOUT',
        'Timed out waiting for Gemini File Search indexing operation to complete',
        504
      );
    }
    attempts += 1;
    if (pollIntervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    const opResponse = await fetchFn(buildResourceUrl(GEMINI_API_BASE_V1BETA, current.name), {
      method: 'GET',
      headers: {
        'x-goog-api-key': apiKey,
      },
    });
    if (!opResponse.ok) {
      await parseGeminiErrorResponse(opResponse, apiKey);
    }
    current = await opResponse.json();
  }

  if (current?.error) {
    throw buildServiceError(
      'GEMINI_INDEX_OPERATION_FAILED',
      current.error.message || 'Gemini indexing operation failed',
      502,
      current.error
    );
  }

  return current;
}

async function uploadFileToFileSearchStore({
  firm,
  storeId,
  filePath,
  buffer,
  displayName,
  mimeType = 'application/pdf',
  customMetadata = {},
  fetchImpl,
  pollIntervalMs,
  maxPolls,
}) {
  if (!storeId) {
    throw buildServiceError('GEMINI_STORE_MISSING', 'Firm File Search store ID is required', 400);
  }

  const fetchFn = getFetch(fetchImpl);
  const apiKey = resolveGeminiApiKey(firm);
  const fileBuffer = buffer || (filePath ? await fs.promises.readFile(filePath) : null);
  if (!fileBuffer || fileBuffer.length === 0) {
    throw buildServiceError('EMPTY_PRECEDENT_FILE', 'Cannot index an empty precedent document', 400);
  }

  const normalizedMetadata = normalizeCustomMetadata(customMetadata);
  const startResponse = await fetchFn(
    `${buildResourceUrl(GEMINI_UPLOAD_BASE_V1BETA, storeId)}:uploadToFileSearchStore`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(fileBuffer.length),
        'X-Goog-Upload-Header-Content-Type': mimeType,
      },
      body: JSON.stringify({
        displayName,
        mimeType,
        ...(normalizedMetadata.length > 0 ? { customMetadata: normalizedMetadata } : {}),
      }),
    }
  );

  if (!startResponse.ok) {
    await parseGeminiErrorResponse(startResponse, apiKey);
  }

  const uploadUrl = startResponse.headers.get('x-goog-upload-url');
  if (!uploadUrl) {
    throw buildServiceError(
      'GEMINI_UPLOAD_SESSION_MISSING',
      'Gemini resumable upload did not return an upload session URL',
      502
    );
  }

  const uploadResponse = await fetchFn(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(fileBuffer.length),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: fileBuffer,
  });

  if (!uploadResponse.ok) {
    await parseGeminiErrorResponse(uploadResponse, apiKey);
  }

  const initialOperation = await uploadResponse.json();
  const completedOperation = await pollOperationUntilDone(initialOperation, apiKey, {
    fetchImpl: fetchFn,
    pollIntervalMs,
    maxPolls,
  });

  const geminiDocumentName =
    completedOperation?.response?.documentName ||
    completedOperation?.response?.name ||
    completedOperation?.metadata?.documentName ||
    null;

  return {
    geminiDocumentName,
    operationName: completedOperation?.name || initialOperation?.name || null,
  };
}

async function deleteDocumentFromFileSearchStore({ firm, geminiDocumentName, fetchImpl }) {
  if (!geminiDocumentName) {
    return { deleted: false, reason: 'NO_GEMINI_DOCUMENT' };
  }

  const fetchFn = getFetch(fetchImpl);
  const apiKey = resolveGeminiApiKey(firm);
  const response = await fetchFn(
    `${buildResourceUrl(GEMINI_API_BASE_V1BETA, geminiDocumentName)}?force=true`,
    {
      method: 'DELETE',
      headers: {
        'x-goog-api-key': apiKey,
      },
    }
  );

  if (response.status === 404) {
    return { deleted: false, reason: 'NOT_FOUND' };
  }
  if (!response.ok) {
    await parseGeminiErrorResponse(response, apiKey);
  }
  return { deleted: true };
}

function buildMetadataFilterExpression({ statutoryDomain, docType } = {}) {
  const clauses = [];
  const escapeString = (value) => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  if (statutoryDomain && String(statutoryDomain).trim()) {
    clauses.push(`statutory_domain = "${escapeString(String(statutoryDomain).trim())}"`);
  }
  if (docType && String(docType).trim()) {
    clauses.push(`doc_type = "${escapeString(String(docType).trim())}"`);
  }
  return clauses.join(' AND ');
}

function extractGroundingChunks(candidate = {}) {
  const groundingMetadata = candidate?.groundingMetadata || {};
  const chunks = Array.isArray(groundingMetadata.groundingChunks)
    ? groundingMetadata.groundingChunks
    : [];

  return chunks
    .map((chunk, index) => {
      const ctx = chunk?.retrievedContext || {};
      return {
        index,
        title: ctx.title || null,
        text: ctx.text || null,
        uri: ctx.uri || null,
        documentName: ctx.documentName || ctx.fileSearchStore || null,
      };
    })
    .filter((item) => item.title || item.uri || item.documentName || item.text);
}

async function askFileSearchStore({
  firm,
  query,
  metadataFilter = '',
  model = DEFAULT_PRECEDENT_MODEL,
  fetchImpl,
}) {
  const storeId = firm?.aiConfig?.geminiFileSearchStoreId;
  if (!storeId) {
    return {
      answer: '',
      chunks: [],
      groundingMetadata: null,
      model,
    };
  }

  const fetchFn = getFetch(fetchImpl);
  const apiKey = resolveGeminiApiKey(firm);
  const fileSearchConfig = {
    fileSearchStoreNames: [storeId],
    ...(metadataFilter ? { metadataFilter } : {}),
  };

  const requestBody = {
    systemInstruction: {
      parts: [
        {
          text: [
            'You are a legal and regulatory precedent research assistant for a compliance, CA, or CS firm.',
            'Answer strictly using only the passages retrieved from the firm File Search store.',
            'Do not invent citations, sections, or precedent titles.',
            'If the retrieved precedents do not answer the question, state clearly that no matching precedent was found.',
          ].join(' '),
        },
      ],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: String(query || '').trim() }],
      },
    ],
    tools: [{ fileSearch: fileSearchConfig }],
  };

  const response = await fetchFn(buildGenerateContentUrl(model), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    await parseGeminiErrorResponse(response, apiKey);
  }

  const payload = await response.json();
  const candidate = payload?.candidates?.[0] || {};
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const answer = parts
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();

  return {
    answer,
    chunks: extractGroundingChunks(candidate),
    groundingMetadata: candidate?.groundingMetadata || null,
    model,
  };
}

module.exports = {
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_PRECEDENT_MODEL,
  resolveGeminiApiKey,
  normalizeCustomMetadata,
  buildMetadataFilterExpression,
  extractGroundingChunks,
  ensureFirmFileSearchStore,
  uploadFileToFileSearchStore,
  deleteDocumentFromFileSearchStore,
  askFileSearchStore,
};
