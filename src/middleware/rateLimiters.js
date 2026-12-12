const rateLimit = require('express-rate-limit');
const { createHash } = require('crypto');
const { RedisStore } = require('rate-limit-redis');
const config = require('../config/config');
const { getRedisClient, isRedisReady, isRedisFallbackAllowed } = require('../config/redis');
const metricsService = require('../services/metrics.service');
const jwtService = require('../services/jwt.service');
const { getCookieValue } = require('../utils/requestCookies');
const { logSecurityEvent } = require('./securityAudit.middleware');
const { logSecurityAuditEvent, SECURITY_AUDIT_ACTIONS } = require('../services/securityAudit.service');
const log = require('../utils/log');

const DEFAULT_RATE_LIMIT_MESSAGE = 'Too many requests. Please wait a moment before trying again.';
const FORGOT_PASSWORD_RATE_LIMIT_MESSAGE = 'Too many password reset requests. Please wait a few minutes before trying again.';
const FORGOT_PASSWORD_PATH_PATTERN = /\bforgot[-_]password\b/i;
let hasWarnedRedisRateLimitFallback = false;

const getRateLimitRedisClient = () => {
  const redis = getRedisClient();
  if (!redis) return null;
  return isRedisReady() ? redis : null;
};

const getRetryAfterSeconds = (req, windowMs) => {
  const reset = req.rateLimit?.resetTime;
  if (!reset) return Math.ceil(windowMs / 1000);
  return Math.max(1, Math.ceil((new Date(reset).getTime() - Date.now()) / 1000));
};

const getRateLimitMessage = (req, name) => {
  const requestPath = String(req.originalUrl || req.path || '');
  if (name === 'forgotPasswordLimiter' || FORGOT_PASSWORD_PATH_PATTERN.test(requestPath)) {
    return FORGOT_PASSWORD_RATE_LIMIT_MESSAGE;
  }
  return DEFAULT_RATE_LIMIT_MESSAGE;
};

const createRedisStore = (redis = getRateLimitRedisClient(), prefix = 'ratelimit:') => {
  if (!redis) {
    if (process.env.NODE_ENV === 'production' && !hasWarnedRedisRateLimitFallback) {
      hasWarnedRedisRateLimitFallback = true;
      log.warn('[RATE_LIMIT] Redis unavailable in production; falling back to in-memory rate limiting for this instance.');
    }
    return null;
  }

  return new RedisStore({
    sendCommand: async (...args) => {
      if (!isRedisReady()) {
        throw new Error('Redis is not ready');
      }
      if (typeof redis.call === 'function') {
        return redis.call(...args);
      }
      const [command, ...commandArgs] = args;
      const normalizedCommand = String(command || '').toLowerCase();
      if (normalizedCommand && typeof redis[normalizedCommand] === 'function') {
        return redis[normalizedCommand](...commandArgs);
      }
      throw new Error(`Redis client does not support command: ${command}`);
    },
    prefix,
  });
};

const createRateLimitHandler = (name, windowMs) => async (req, res) => {
  const retryAfter = getRetryAfterSeconds(req, windowMs);
  const message = getRateLimitMessage(req, name);
  if (name === 'authLimiter') {
    const redis = getRateLimitRedisClient();
    if (redis) {
      const blockKey = `ratelimit:auth:block:${ipKeyGenerator(req)}`;
      await redis.set(blockKey, '1', 'EX', config.security.rateLimit.authBlockSeconds);
    }
  }
  res.setHeader('Retry-After', String(retryAfter));
  metricsService.recordRateLimitHit(name);
  metricsService.recordApiRateLimitExceeded();
  await logSecurityEvent(req, {
    action: 'RATE_LIMIT_EXCEEDED',
    metadata: { limiter: name, retryAfter, message },
  });
  if (name === 'signupLimiter') {
    await logSecurityAuditEvent({
      req,
      action: SECURITY_AUDIT_ACTIONS.SIGNUP_RATE_LIMITED,
      resource: 'auth/signup',
      metadata: { limiter: name, retryAfter },
      description: 'Signup rate limit exceeded',
    });
  }
  res.status(429).json({
    success: false,
    error: 'RATE_LIMIT_EXCEEDED',
    message,
    retryAfter,
  });
};

const createLimiter = ({ name, windowMs, max, keyGenerator, skip, failClosedWhenRedisUnavailable = false }) => {
  let memoryLimiter = null;
  let redisLimiter = null;
  let boundRedisClient = null;

  const buildLimiter = (store) => rateLimit({
    windowMs,
    max,
    keyGenerator,
    store: store || undefined,
    standardHeaders: true,
    legacyHeaders: false,
    skip,
    handler: createRateLimitHandler(name, windowMs),
    validate: false,
    passOnStoreError: !failClosedWhenRedisUnavailable,
  });

  const getLimiter = () => {
    const redis = getRateLimitRedisClient();
    if (redis) {
      if (!redisLimiter || boundRedisClient !== redis) {
        boundRedisClient = redis;
        redisLimiter = buildLimiter(createRedisStore(redis, `ratelimit:${name}:`));
      }
      return redisLimiter;
    }

    if (process.env.NODE_ENV === 'production' && !hasWarnedRedisRateLimitFallback) {
      hasWarnedRedisRateLimitFallback = true;
      log.warn('[RATE_LIMIT] Redis unavailable in production; falling back to in-memory rate limiting for this instance.');
    }
    if (!memoryLimiter) {
      memoryLimiter = buildLimiter(null);
    }
    return memoryLimiter;
  };

  return (req, res, next) => {
    if (failClosedWhenRedisUnavailable && process.env.NODE_ENV === 'production' && !isRedisReady()) {
      return res.status(503).json({
        success: false,
        error: 'SECURITY_DEPENDENCY_UNAVAILABLE',
        message: 'Redis is required for this security-sensitive endpoint.',
      });
    }
    return getLimiter()(req, res, next);
  };
};

const normalizeIp = (value) => String(value || '')
  .split(',')[0]
  .trim()
  .replace(/^::ffff:/i, '') || 'unknown';

const hashKeyPart = (value) => createHash('sha256').update(String(value)).digest('hex');

const resolveClientIp = (req) => normalizeIp(
  req.headers?.['cf-connecting-ip']
  || req.headers?.['x-forwarded-for']
  || req.headers?.['x-real-ip']
  || req.ip
  || req.ips?.[0]
  || req.socket?.remoteAddress
  || req.connection?.remoteAddress
  || 'unknown',
);

const ipKeyGenerator = (req) => resolveClientIp(req);

const globalApiKeyGenerator = (req) => {
  if (req.user?.xID || req.user?._id) {
    return userOrIpKeyGenerator(req);
  }

  const authHeader = req.headers?.authorization;
  const bearerToken = typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : null;

  if (bearerToken) {
    try {
      const decoded = jwtService.verifyAccessToken(bearerToken);
      if (decoded?.userId) {
        return `user:${decoded.userId}`;
      }
      if (decoded?.xID) {
        return `xid:${decoded.xID}`;
      }
    } catch (_) {
      // Fall back to IP throttling for missing/expired/invalid bearer tokens.
    }
  }

  return `ip:${resolveClientIp(req)}`;
};

const userOrIpKeyGenerator = (req) => req.user?.xID || req.user?._id || `ip:${ipKeyGenerator(req)}`;
const otpVerifyKeyGenerator = (req) => {
  if (req.user?.xID || req.user?._id) {
    return userOrIpKeyGenerator(req);
  }

  if (req.body?.xID) {
    return `xid:${req.body.xID}`;
  }

  if (req.body?.email) {
    return `email:${hashKeyPart(String(req.body.email).toLowerCase().trim())}`;
  }

  if (req.body?.preAuthToken) {
    return `token:${hashKeyPart(req.body.preAuthToken)}`;
  }

  return `ip:${ipKeyGenerator(req)}`;
};

const otpResendKeyGenerator = (req) => {
  if (req.body?.email) {
    return `email:${hashKeyPart(String(req.body.email).toLowerCase().trim())}`;
  }

  return `ip:${ipKeyGenerator(req)}`;
};

const normalizeSignupIdentifier = (value) => String(value || '').trim().toLowerCase();

const signupKeyGenerator = (req) => {
  const ipPart = `ip:${ipKeyGenerator(req)}`;
  const emailRaw = req.body?.email;
  const emailPart = emailRaw
    ? `email:${hashKeyPart(normalizeSignupIdentifier(emailRaw))}`
    : null;

  const workspaceRaw = req.body?.firmSlug
    || req.body?.workspaceSlug
    || req.body?.workspace
    || req.body?.workspaceName
    || req.body?.firmName
    || req.body?.companyName
    || req.body?.organizationName;
  const workspacePart = workspaceRaw
    ? `workspace:${hashKeyPart(normalizeSignupIdentifier(workspaceRaw))}`
    : null;

  return [ipPart, emailPart, workspacePart].filter(Boolean).join('|');
};

const refreshUserKeyGenerator = (req) => {
  const accessToken = getCookieValue(req.headers?.cookie, 'accessToken');
  if (accessToken) {
    try {
      const decoded = jwtService.verifyAccessToken(accessToken);
      if (decoded?.userId) {
        return `user:${decoded.userId}`;
      }
    } catch (_) {
      // Fallback below for invalid/expired/missing access tokens.
    }
  }

  const refreshToken = getCookieValue(req.headers?.cookie, 'refreshToken');
  if (refreshToken) {
    return `token:${createHash('sha256').update(refreshToken).digest('hex')}`;
  }

  return `ip:${ipKeyGenerator(req)}`;
};

const globalApiLimiter = createLimiter({
  name: 'globalApiLimiter',
  windowMs: config.security.rateLimit.globalWindowSeconds * 1000,
  max: config.security.rateLimit.global,
  keyGenerator: globalApiKeyGenerator,
});

const authLimiter = createLimiter({
  name: 'authLimiter',
  failClosedWhenRedisUnavailable: true,
  windowMs: config.security.rateLimit.authWindowSeconds * 1000,
  max: config.security.rateLimit.auth,
  keyGenerator: ipKeyGenerator,
});

const loginLimiter = createLimiter({
  name: 'loginLimiter',
  failClosedWhenRedisUnavailable: true,
  windowMs: config.security.rateLimit.loginWindowSeconds * 1000,
  max: config.security.rateLimit.loginPerMinute,
  keyGenerator: ipKeyGenerator,
});

const forgotPasswordLimiter = createLimiter({
  name: 'forgotPasswordLimiter',
  failClosedWhenRedisUnavailable: true,
  windowMs: config.security.rateLimit.forgotPasswordWindowSeconds * 1000,
  max: config.security.rateLimit.forgotPasswordPerMinute,
  keyGenerator: ipKeyGenerator,
});

const publicLimiter = createLimiter({
  name: 'publicLimiter',
  windowMs: config.security.rateLimit.publicWindowSeconds * 1000,
  max: config.security.rateLimit.publicPerMinute,
  keyGenerator: ipKeyGenerator,
});


const publicUploadLimiter = createLimiter({
  name: 'publicUploadLimiter',
  windowMs: config.security.rateLimit.publicWindowSeconds * 1000,
  max: Math.max(1, Math.floor(config.security.rateLimit.publicPerMinute / 2)),
  keyGenerator: ipKeyGenerator,
});

const signupLimiter = createLimiter({
  name: 'signupLimiter',
  failClosedWhenRedisUnavailable: true,
  windowMs: config.security.rateLimit.signupWindowSeconds * 1000,
  max: config.security.rateLimit.signupPerHour,
  keyGenerator: signupKeyGenerator,
});

const authBlockEnforcer = async (req, res, next) => {
  try {
    const redis = getRateLimitRedisClient();
    if (!redis) {
      if (process.env.NODE_ENV === 'production' && !isRedisFallbackAllowed()) {
        return res.status(503).json({
          success: false,
          error: 'SECURITY_DEPENDENCY_UNAVAILABLE',
          message: 'Redis is required for this security-sensitive endpoint.',
        });
      }
      return next();
    }
    const key = `ratelimit:auth:block:${ipKeyGenerator(req)}`;
    const ttl = await redis.ttl(key);
    if (ttl > 0) {
      const message = getRateLimitMessage(req, 'authBlockEnforcer');
      res.setHeader('Retry-After', String(ttl));
      return res.status(429).json({
        success: false,
        error: 'RATE_LIMIT_EXCEEDED',
        message,
        retryAfter: ttl,
      });
    }
    return next();
  } catch (error) {
    log.warn('[RATE_LIMIT] authBlockEnforcer Redis check failed; bypassing block check:', error.message);
    if (process.env.NODE_ENV === 'production' && !isRedisFallbackAllowed()) {
      return res.status(503).json({
        success: false,
        error: 'SECURITY_DEPENDENCY_UNAVAILABLE',
        message: 'Redis is required for this security-sensitive endpoint.',
      });
    }
    return next();
  }
};

const sensitiveLimiter = createLimiter({
  name: 'sensitiveLimiter',
  failClosedWhenRedisUnavailable: true,
  windowMs: config.security.rateLimit.sensitiveWindowSeconds * 1000,
  max: config.security.rateLimit.sensitivePerWindow,
  keyGenerator: userOrIpKeyGenerator,
});

const otpVerifyLimiter = createLimiter({
  name: 'otpVerifyLimiter',
  failClosedWhenRedisUnavailable: true,
  windowMs: config.security.rateLimit.otpVerifyWindowSeconds * 1000,
  max: config.security.rateLimit.otpVerifyPerMinute,
  keyGenerator: otpVerifyKeyGenerator,
});

const otpResendLimiter = createLimiter({
  name: 'otpResendLimiter',
  failClosedWhenRedisUnavailable: true,
  windowMs: config.security.rateLimit.otpResendWindowSeconds * 1000,
  max: config.security.rateLimit.otpResendPerMinute,
  keyGenerator: otpResendKeyGenerator,
});

const userReadLimiter = createLimiter({
  name: 'userReadLimiter',
  windowMs: config.security.rateLimit.userReadWindowSeconds * 1000,
  max: config.security.rateLimit.userReadPerMinute,
  keyGenerator: userOrIpKeyGenerator,
});

const userWriteLimiter = createLimiter({
  name: 'userWriteLimiter',
  windowMs: config.security.rateLimit.userWriteWindowSeconds * 1000,
  max: config.security.rateLimit.userWritePerMinute,
  keyGenerator: userOrIpKeyGenerator,
});

const attachmentLimiter = sensitiveLimiter;
const searchLimiter = createLimiter({
  name: 'searchLimiter',
  windowMs: config.security.rateLimit.searchWindowSeconds * 1000,
  max: config.security.rateLimit.searchPerMinute,
  keyGenerator: userOrIpKeyGenerator,
});

const superadminLimiter = createLimiter({
  name: 'superadminLimiter',
  windowMs: config.security.rateLimit.superadminWindowSeconds * 1000,
  max: config.security.rateLimit.superadminPerMinute,
  keyGenerator: userOrIpKeyGenerator,
});

const profileLimiter = createLimiter({
  name: 'profileLimiter',
  windowMs: config.security.rateLimit.profileWindowSeconds * 1000,
  max: config.security.rateLimit.profilePerMinute,
  keyGenerator: userOrIpKeyGenerator,
  skip: (req) => !req.user,
});

const refreshIpLimiter = createLimiter({
  name: 'refreshIpLimiter',
  windowMs: config.security.rateLimit.refreshIpWindowSeconds * 1000,
  max: config.security.rateLimit.refreshIpPerMinute,
  keyGenerator: ipKeyGenerator,
});

const refreshUserLimiter = createLimiter({
  name: 'refreshUserLimiter',
  windowMs: config.security.rateLimit.refreshUserWindowSeconds * 1000,
  max: config.security.rateLimit.refreshUserPerWindow,
  keyGenerator: refreshUserKeyGenerator,
});

const internalMetricsLimiter = createLimiter({
  name: 'internalMetricsLimiter',
  windowMs: config.security.rateLimit.internalMetricsWindowSeconds * 1000,
  max: config.security.rateLimit.internalMetricsPerMinute,
  keyGenerator: userOrIpKeyGenerator,
});

const contactLimiter = createLimiter({
  name: 'contactLimiter',
  windowMs: config.security.rateLimit.contactWindowSeconds * 1000,
  max: config.security.rateLimit.contactPerWindow,
  keyGenerator: ipKeyGenerator,
});

const formSubmitLimiter = createLimiter({
  name: 'formSubmitLimiter',
  windowMs: config.security.rateLimit.formSubmitWindowSeconds * 1000,
  max: config.security.rateLimit.formSubmitPerWindow,
  keyGenerator: ipKeyGenerator,
});

const commentLimiter = createLimiter({
  name: 'commentLimiter',
  windowMs: config.security.rateLimit.commentWindowSeconds * 1000,
  max: config.security.rateLimit.commentPerMinute,
  keyGenerator: userOrIpKeyGenerator,
});

const fileUploadLimiter = createLimiter({
  name: 'fileUploadLimiter',
  windowMs: config.security.rateLimit.fileUploadWindowSeconds * 1000,
  max: config.security.rateLimit.fileUploadPerMinute,
  keyGenerator: userOrIpKeyGenerator,
});

const debugLimiter = createLimiter({
  name: 'debugLimiter',
  windowMs: config.security.rateLimit.debugWindowSeconds * 1000,
  max: config.security.rateLimit.debugPerMinute,
  keyGenerator: userOrIpKeyGenerator,
});

const superadminAdminResendLimiter = superadminLimiter;
const superadminAdminLifecycleLimiter = superadminLimiter;
const superadminAdminManagementLimiter = superadminLimiter;

module.exports = {
  globalApiLimiter,
  authLimiter,
  loginLimiter,
  forgotPasswordLimiter,
  publicLimiter,
  signupLimiter,
  publicUploadLimiter,
  authBlockEnforcer,
  sensitiveLimiter,
  otpVerifyLimiter,
  otpResendLimiter,
  userReadLimiter,
  userWriteLimiter,
  attachmentLimiter,
  searchLimiter,
  superadminLimiter,
  profileLimiter,
  refreshIpLimiter,
  refreshUserLimiter,
  internalMetricsLimiter,
  contactLimiter,
  formSubmitLimiter,
  commentLimiter,
  fileUploadLimiter,
  debugLimiter,
  superadminAdminResendLimiter,
  superadminAdminLifecycleLimiter,
  superadminAdminManagementLimiter,
};
