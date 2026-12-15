#!/usr/bin/env node
require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { maskSensitiveObject } = require('../src/utils/pii');
const errorHandler = require('../src/middleware/errorHandler');
const { getCookieValue } = require('../src/utils/requestCookies');
const { isActiveStatus } = require('../src/utils/status.utils');

function createMockResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function testSensitiveLogMasking() {
  const masked = maskSensitiveObject({
    Authorization: 'Bearer very-secret-token',
    cookie: 'refreshToken=very-secret-cookie',
    password: 'SuperSecret123!',
    accessToken: '<test-access-token>',
    refreshToken: 'refresh-token-value',
    mfaSecret: '<test-mfa-secret>',
    twoFactorSecret: '<test-twofactor-secret>',
    totpSecret: '<test-totp-secret>',
  });

  assert.strictEqual(masked.Authorization, '[REDACTED]');
  assert.strictEqual(masked.cookie, '[REDACTED]');
  assert.strictEqual(masked.password, '[REDACTED]');
  assert.strictEqual(masked.mfaSecret, '[REDACTED]');
  assert.strictEqual(masked.twoFactorSecret, '[REDACTED]');
  assert.strictEqual(masked.totpSecret, '[REDACTED]');
  assert.strictEqual(masked.accessToken, '[REDACTED]');
  assert.strictEqual(masked.refreshToken, '[REDACTED]');
}

function testErrorHandlerHidesServerDetails() {
  const req = { requestId: 'req-1' };
  const res = createMockResponse();
  const err = new Error('database timeout with stack details');
  err.statusCode = 500;
  errorHandler(err, req, res, () => {});

  assert.strictEqual(res.statusCode, 500);
  assert.strictEqual(res.body.message, 'Internal server error');
  assert.ok(!JSON.stringify(res.body).includes('stack'));
  assert.ok(!JSON.stringify(res.body).includes('database timeout'));
}

function testServerHardeningWiring() {
  const serverPath = path.join(__dirname, '..', 'src', 'app', 'createApp.js');
  const serverCode = fs.readFileSync(serverPath, 'utf8');

  assert.match(serverCode, /contentSecurityPolicy:\s*\{/);
  assert.match(serverCode, /referrerPolicy:\s*\{\s*policy:\s*'strict-origin-when-cross-origin'/);
  assert.ok(serverCode.includes('hsts: isProduction ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false'));
  assert.match(serverCode, /app\.post\('\/api\/csp-violation'/);
  assert.match(serverCode, /if\s*\(!isProduction\)\s*\{[\s\S]*?app\.use\('\/api\/debug'/s);
}

function testRateLimiterExports() {
  const rateLimiters = require('../src/middleware/rateLimiters');
  assert.strictEqual(typeof rateLimiters.loginLimiter, 'function');
  assert.strictEqual(typeof rateLimiters.forgotPasswordLimiter, 'function');
  assert.strictEqual(typeof rateLimiters.publicLimiter, 'function');
}

function testCookieParsingUtility() {
  const cookieHeader = 'theme=dark; refreshToken=refresh%3Dtoken%3Dvalue; accessToken=<test-access-token>';
  assert.strictEqual(getCookieValue(cookieHeader, 'theme'), 'dark');
  assert.strictEqual(getCookieValue(cookieHeader, 'refreshToken'), 'refresh=token=value');
  assert.strictEqual(getCookieValue(cookieHeader, 'accessToken'), '<test-access-token>');
  assert.strictEqual(getCookieValue(cookieHeader, 'missing'), null);
}

function testActiveStatusNormalization() {
  assert.strictEqual(isActiveStatus('active'), true);
  assert.strictEqual(isActiveStatus('ACTIVE'), true);
  assert.strictEqual(isActiveStatus(' Active '), true);
  assert.strictEqual(isActiveStatus('suspended'), false);
  assert.strictEqual(isActiveStatus(null), false);
  assert.strictEqual(isActiveStatus(undefined), false);
}

async function testLoginOtpDistributedCooldownFallback() {
  const authCtrlPath = require.resolve('../src/controllers/auth.controller');
  const bcryptPath = require.resolve('bcrypt');
  const userModelPath = require.resolve('../src/models/User.model');
  const redisConfigPath = require.resolve('../src/config/redis');
  const mongoose = require('mongoose');

  const source = fs.readFileSync(authCtrlPath, 'utf8');
  assert.strictEqual(source.includes('loginOtpCacheFallback'), false, 'per-process OTP Map fallback must be removed');

  const origAuthCtrl = require.cache[authCtrlPath];
  const origBcrypt = require.cache[bcryptPath];
  const origUserModel = require.cache[userModelPath];
  const origRedis = require.cache[redisConfigPath];
  const origReadyStateDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

  let lastSentAt = null;
  const mockUserModel = {
    findOneAndUpdate: async (filter, update) => {
      const cutoff = filter.$or?.[1]?.loginOtpLastSentAt?.$lte;
      if (lastSentAt === null || (cutoff && lastSentAt <= cutoff)) {
        lastSentAt = update.$set.loginOtpLastSentAt;
        return { _id: 'u-otp-1', loginOtpLastSentAt: lastSentAt };
      }
      return null;
    },
    findById: () => ({
      select: () => ({
        lean: async () => ({ loginOtpLastSentAt: lastSentAt }),
      }),
    }),
  };

  try {
    require.cache[bcryptPath] = { id: bcryptPath, filename: bcryptPath, loaded: true, exports: { hash: async () => 'h', compare: async () => true } };
    require.cache[userModelPath] = { id: userModelPath, filename: userModelPath, loaded: true, exports: mockUserModel };
    require.cache[redisConfigPath] = {
      id: redisConfigPath,
      filename: redisConfigPath,
      loaded: true,
      exports: { getRedisClient: () => null, isRedisReady: () => false },
    };
    Object.defineProperty(mongoose.connection, 'readyState', { configurable: true, get: () => 1 });
    delete require.cache[authCtrlPath];

    const authCtrl = require('../src/controllers/auth.controller');
    assert.strictEqual(authCtrl.__private.getAuthRedisClient(), null);

    const first = await authCtrl.__private.acquireLoginOtpCooldownLock({ _id: 'u-otp-1', firmId: 'firm-1' });
    assert.strictEqual(first.acquired, true);

    const second = await authCtrl.__private.acquireLoginOtpCooldownLock({ _id: 'u-otp-1', firmId: 'firm-1' });
    assert.strictEqual(second.acquired, false);
    assert.ok(second.retryAfter >= 1);
  } finally {
    if (origReadyStateDescriptor) {
      Object.defineProperty(mongoose.connection, 'readyState', origReadyStateDescriptor);
    }
    if (origAuthCtrl) require.cache[authCtrlPath] = origAuthCtrl;
    else delete require.cache[authCtrlPath];
    if (origBcrypt) require.cache[bcryptPath] = origBcrypt;
    else delete require.cache[bcryptPath];
    if (origUserModel) require.cache[userModelPath] = origUserModel;
    else delete require.cache[userModelPath];
    if (origRedis) require.cache[redisConfigPath] = origRedis;
    else delete require.cache[redisConfigPath];
  }
}

async function run() {
  testSensitiveLogMasking();
  testErrorHandlerHidesServerDetails();
  testServerHardeningWiring();
  testRateLimiterExports();
  testCookieParsingUtility();
  testActiveStatusNormalization();
  await testLoginOtpDistributedCooldownFallback();
  console.log('coreSecurityHardeningPhase2 tests passed');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
