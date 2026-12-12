'use strict';

const Firm = require('../../models/Firm.model');
const AiAuditLog = require('../../models/AiAuditLog.model');
const { decrypt } = require('../../utils/encryption');
const geminiProvider = require('./providers/gemini.provider');
const log = require('../../utils/log');

const ALLOWED_AUDIT_FEATURES = new Set([
  'documentAnalysis',
  'docketDrafting',
  'routingSuggestions',
  'eod_digest',
  'other',
]);

function resolveFirmGeminiApiKey(firm) {
  const aiConfig = firm?.aiConfig || {};
  const provider = String(aiConfig.provider || '').toLowerCase();
  const credentialProvider = String(aiConfig.credentialProvider || provider || '').toLowerCase();
  const rawEncrypted = aiConfig.encryptedKey || aiConfig.apiKey;

  if (provider === 'gemini' && (!credentialProvider || credentialProvider === 'gemini') && rawEncrypted) {
    try {
      const decrypted = decrypt(rawEncrypted);
      if (decrypted && String(decrypted).trim()) {
        return {
          apiKey: String(decrypted).trim(),
          model: String(aiConfig.model || '').trim() || undefined,
        };
      }
    } catch (error) {
      log.warn('[GEMINI_TASK] Failed to decrypt firm Gemini credential; falling back to system key', {
        firmId: firm?._id ? String(firm._id) : null,
        message: error.message,
      });
    }
  }

  const systemKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!systemKey) {
    return { apiKey: null, model: undefined };
  }

  return {
    apiKey: systemKey,
    model: String(aiConfig.model || '').trim() || undefined,
  };
}

async function writeGeminiAuditSafe(entry) {
  try {
    await AiAuditLog.create(entry);
  } catch (err) {
    log.warn('[GEMINI_TASK] Failed to write AI audit log', {
      firmId: entry?.firmId || null,
      featureName: entry?.featureName || null,
      message: String(err?.message || 'audit_failed').slice(0, 160),
    });
  }
}

/**
 * Execute a firm-scoped structured Gemini task, failing open cleanly if quota,
 * credentials, or upstream responses are unavailable.
 */
async function runFirmGeminiTask({
  firmId,
  feature = 'other',
  prompt,
  systemInstruction,
  responseSchema,
  temperature = 0.2,
  maxOutputTokens = 1500,
  requestId = null,
  aiClient = geminiProvider,
} = {}) {
  if (!firmId || !prompt) {
    return { ok: false, skipped: true, reason: 'invalid_task_input', data: null };
  }

  const firm = await Firm.findById(firmId).select('aiConfig').lean().catch(() => null);
  const { apiKey, model } = resolveFirmGeminiApiKey(firm);

  if (!apiKey) {
    return { ok: false, skipped: true, reason: 'missing_gemini_api_key', data: null };
  }

  const auditFeature = ALLOWED_AUDIT_FEATURES.has(feature) ? feature : 'other';
  const startedAt = Date.now();

  try {
    const result = await aiClient.generateStructuredJson({
      prompt,
      systemInstruction,
      responseSchema,
      apiKey,
      model,
      temperature,
      maxOutputTokens,
    });

    await writeGeminiAuditSafe({
      firmId: String(firmId),
      ...(requestId ? { requestId } : {}),
      featureName: auditFeature,
      provider: 'gemini',
      model: result?.model || model || null,
      status: 'SUCCESS',
      latencyMs: Date.now() - startedAt,
    });

    return {
      ok: true,
      skipped: false,
      model: result?.model || model || null,
      data: result?.data ?? null,
    };
  } catch (error) {
    await writeGeminiAuditSafe({
      firmId: String(firmId),
      ...(requestId ? { requestId } : {}),
      featureName: auditFeature,
      provider: 'gemini',
      model: model || null,
      status: 'FAILED',
      latencyMs: Date.now() - startedAt,
      error: {
        code: String(error?.code || 'GEMINI_TASK_FAILED'),
        status: Number.isFinite(Number(error?.status)) ? Number(error.status) : null,
        message: String(error?.message || 'Gemini request failed').slice(0, 180),
        provider: 'gemini',
      },
    });

    log.warn('[GEMINI_TASK] Structured Gemini task degraded cleanly', {
      firmId: String(firmId),
      feature,
      code: error?.code || null,
      status: error?.status || null,
      message: error?.message,
    });

    return {
      ok: false,
      skipped: true,
      reason: error?.code || 'gemini_request_failed',
      error: error?.message || 'Gemini request failed',
      data: null,
    };
  }
}

module.exports = {
  runFirmGeminiTask,
  resolveFirmGeminiApiKey,
};
