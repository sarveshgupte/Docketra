'use strict';

const log = require('../../../utils/log');

const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const REDACTED_API_KEY = '[REDACTED_API_KEY]';
const REDACTED_PROMPT = '[REDACTED_PROMPT]';

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactExactValue(text, value, replacement) {
  if (!value || typeof value !== 'string') {
    return text;
  }
  return text.replace(new RegExp(escapeRegExp(value), 'g'), replacement);
}

function redactProviderErrorBody(body, sensitiveValues = {}) {
  let safeBody = typeof body === 'string' ? body : JSON.stringify(body || {});

  safeBody = safeBody
    .replace(/([?&](?:key|api_key|apiKey)=)[^&\s"'<>]+/gi, `$1${REDACTED_API_KEY}`)
    .replace(/("(?:key|api_key|apiKey)"\s*:\s*")[^"]+/gi, `$1${REDACTED_API_KEY}`)
    .replace(/((?:x-goog-api-key|authorization)\s*[:=]\s*)[^\s"',}]+/gi, `$1${REDACTED_API_KEY}`);

  const apiKey = sensitiveValues.apiKey;
  safeBody = redactExactValue(safeBody, apiKey, REDACTED_API_KEY);
  if (apiKey) {
    safeBody = redactExactValue(safeBody, encodeURIComponent(apiKey), REDACTED_API_KEY);
  }

  safeBody = redactExactValue(safeBody, sensitiveValues.message, REDACTED_PROMPT);
  safeBody = redactExactValue(safeBody, sensitiveValues.systemInstruction, REDACTED_PROMPT);

  return safeBody.slice(0, 250);
}

function buildGenerateContentUrl(model) {
  const modelPath = String(model)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${GEMINI_API_BASE_URL}/${modelPath}:generateContent`;
}

function getGeminiErrorMessage(status, model) {
  if (status === 401 || status === 403) {
    return `Invalid or unauthorized Gemini API key (HTTP ${status}). Please verify your GEMINI_API_KEY.`;
  }
  if (status === 402) {
    return 'Google Gemini prepayment credits are depleted (HTTP 402 Payment Required). Please top up credits or use a free-tier API key at https://aistudio.google.com/.';
  }
  if (status === 404) {
    return `Gemini model "${model}" was not found (HTTP 404). Please verify your GEMINI_MODEL setting (e.g. gemini-1.5-flash).`;
  }
  if (status === 429) {
    return 'Google Gemini API rate limit or quota exceeded (HTTP 429). Please wait a moment before retrying.';
  }
  return `Gemini request failed with status ${status}`;
}

function notImplementedError() {
  const error = new Error('Gemini provider is not implemented');
  error.code = 'AI_PROVIDER_NOT_CONFIGURED';
  return error;
}

async function analyze() {
  throw notImplementedError();
}

async function generateDocketFields() {
  throw notImplementedError();
}

/**
 * Shared Gemini generateContent request executor with redacted error reporting.
 */
async function callGeminiGenerateContent(requestBody, options = {}) {
  const apiKey = options.apiKey || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured');
    err.code = 'AI_API_KEY_MISSING';
    throw err;
  }

  const model = options.model || process.env.GEMINI_MODEL || 'gemini-1.5-flash';
  const url = buildGenerateContentUrl(model);

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const body = await response.text();
    const errorMsg = getGeminiErrorMessage(response.status, model);
    const error = new Error(errorMsg);
    error.status = response.status;
    error.provider = 'gemini';
    error.code = response.status === 401 || response.status === 403
      ? 'AI_INVALID_API_KEY'
      : response.status === 402
      ? 'AI_BILLING_DEPLETED'
      : 'AI_PROVIDER_REQUEST_FAILED';
    error.details = redactProviderErrorBody(body, {
      apiKey,
      message: options.redactPrompt,
      systemInstruction: options.redactSystemInstruction,
    });
    throw error;
  }

  const payload = await response.json();
  const textResponse = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!textResponse) {
    log.error('[GEMINI] Response structure mismatch:', {
      model,
      candidateCount: Array.isArray(payload?.candidates) ? payload.candidates.length : 0,
      hasPromptFeedback: Boolean(payload?.promptFeedback),
    });
    const error = new Error('Gemini response missing text content');
    error.provider = 'gemini';
    error.code = 'AI_PROVIDER_RESPONSE_MALFORMED';
    throw error;
  }

  return {
    text: textResponse,
    model,
    _providerMeta: {
      candidates: payload?.candidates,
      promptFeedback: payload?.promptFeedback,
    },
  };
}

/**
 * Generate chat completion response using Gemini API REST endpoint.
 * Suitable for free tier (gemini-1.5-flash) and other Gemini models.
 * 
 * @param {string} message - User message
 * @param {string} systemInstruction - System instruction/context for the advisor mode
 * @param {object} options - Generation options (apiKey, model, temperature, etc.)
 */
async function generateChatResponse(message, systemInstruction, options = {}) {
  const requestBody = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: message,
          },
        ],
      },
    ],
    generationConfig: {
      temperature: options.temperature !== undefined ? options.temperature : 0.7,
      maxOutputTokens: options.maxOutputTokens || 2048,
      ...(options.responseMimeType ? { responseMimeType: options.responseMimeType } : {}),
      ...(options.responseSchema ? { responseSchema: options.responseSchema } : {}),
    },
  };

  if (systemInstruction) {
    requestBody.systemInstruction = {
      parts: [
        {
          text: systemInstruction,
        },
      ],
    };
  }

  return callGeminiGenerateContent(requestBody, {
    ...options,
    redactPrompt: message,
    redactSystemInstruction: systemInstruction,
  });
}

/**
 * Send an in-memory buffer directly to Gemini multimodal generateContent with strict JSON schema output.
 */
async function generateStructuredMultimodalResponse({
  buffer,
  mimeType,
  prompt,
  systemInstruction,
  responseSchema,
  apiKey,
  model,
  temperature = 0.1,
  maxOutputTokens = 1024,
} = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const error = new Error('Non-empty binary buffer is required');
    error.code = 'AI_EMPTY_BUFFER';
    throw error;
  }

  const requestBody = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            inline_data: {
              mime_type: mimeType,
              data: buffer.toString('base64'),
            },
          },
          { text: prompt },
        ],
      },
    ],
    generationConfig: {
      temperature,
      maxOutputTokens,
      responseMimeType: 'application/json',
      ...(responseSchema ? { responseSchema } : {}),
    },
  };

  if (systemInstruction) {
    requestBody.systemInstruction = {
      parts: [{ text: systemInstruction }],
    };
  }

  const result = await callGeminiGenerateContent(requestBody, {
    apiKey,
    model,
    redactPrompt: prompt,
    redactSystemInstruction: systemInstruction,
  });

  try {
    return JSON.parse(result.text);
  } catch (_parseErr) {
    const error = new Error('Gemini returned malformed JSON for structured output');
    error.provider = 'gemini';
    error.code = 'AI_PROVIDER_RESPONSE_MALFORMED';
    throw error;
  }
}

async function generateStructuredJson({
  prompt,
  systemInstruction,
  responseSchema,
  apiKey,
  model,
  temperature = 0.2,
  maxOutputTokens = 2048,
} = {}) {
  const result = await generateChatResponse(prompt, systemInstruction, {
    apiKey,
    model,
    temperature,
    maxOutputTokens,
    responseMimeType: 'application/json',
    responseSchema,
  });

  const cleanText = String(result.text || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/, '');

  try {
    return {
      data: JSON.parse(cleanText),
      model: result.model,
      _providerMeta: result._providerMeta,
    };
  } catch (_parseErr) {
    const error = new Error('Gemini returned malformed JSON for structured output');
    error.provider = 'gemini';
    error.code = 'AI_PROVIDER_RESPONSE_MALFORMED';
    throw error;
  }
}

module.exports = {
  analyze,
  generateDocketFields,
  generateChatResponse,
  generateStructuredJson,
  generateStructuredMultimodalResponse,
  redactProviderErrorBody,
  buildGenerateContentUrl,
};
