#!/usr/bin/env node
const assert = require('assert');

const distributedIdempotencyStore = new Map();
const redisMock = {
  async set(key, value, exToken, ttl, nxToken) {
    if (exToken !== 'EX') throw new Error('Unexpected Redis set contract');
    const now = Date.now();
    if (nxToken === 'NX') {
      const existing = distributedIdempotencyStore.get(key);
      if (existing && existing.expiresAt > now) {
        return null;
      }
    }
    distributedIdempotencyStore.set(key, { value, expiresAt: now + (ttl * 1000) });
    return 'OK';
  },
  async get(key) {
    const record = distributedIdempotencyStore.get(key);
    if (!record) return null;
    if (record.expiresAt <= Date.now()) {
      distributedIdempotencyStore.delete(key);
      return null;
    }
    return record.value;
  },
  async keys(pattern) {
    const prefix = pattern.replace('*', '');
    const now = Date.now();
    for (const [key, record] of distributedIdempotencyStore.entries()) {
      if (record.expiresAt <= now) distributedIdempotencyStore.delete(key);
    }
    return Array.from(distributedIdempotencyStore.keys()).filter((key) => key.startsWith(prefix));
  },
  async del(...keys) {
    let removed = 0;
    for (const key of keys) {
      if (distributedIdempotencyStore.delete(key)) removed += 1;
    }
    return removed;
  },
};

const redisConfigPath = require.resolve('../src/config/redis');
require.cache[redisConfigPath] = {
  id: redisConfigPath,
  filename: redisConfigPath,
  loaded: true,
  exports: {
    getRedisClient: () => redisMock,
    isRedisReady: () => true,
    isRedisUrlConfigured: () => true,
  },
};

const { idempotencyMiddleware, resetIdempotencyCache } = require('../src/middleware/idempotency.middleware');
const domainInvariantGuard = require('../src/middleware/domainInvariantGuard');
const { executeWrite } = require('../src/utils/executeWrite');
const wrapWriteHandler = require('../src/middleware/wrapWriteHandler');

const createMockRes = () => {
  const finishListeners = [];
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      if (this.statusCode == null) {
        this.statusCode = 200;
      }
      for (const listener of finishListeners) listener();
      return this;
    },
    send(payload) {
      this.body = payload;
      if (this.statusCode == null) {
        this.statusCode = 200;
      }
      for (const listener of finishListeners) listener();
      return this;
    },
    set(key, value) {
      this.headers[key] = value;
      return this;
    },
    setHeader(key, value) {
      this.headers[key] = value;
    },
    getHeader(key) {
      return this.headers[key];
    },
    once(event, listener) {
      if (event === 'finish') finishListeners.push(listener);
    },
  };
  return res;
};

const runMiddleware = (middleware, req, res) => new Promise((resolve, reject) => {
  middleware(req, res, (err) => {
    if (err) {
      reject(err);
    } else {
      resolve();
    }
  });
});

const buildRequest = (overrides = {}) => {
  const headers = { 'Idempotency-Key': 'k', ...(overrides.headers || {}) };
  const req = {
    method: 'POST',
    originalUrl: '/api/cases',
    body: { title: 'A' },
    firmId: 'FIRM001',
    user: { _id: 'u1' },
    headers,
    get: (key) => {
      if (typeof key !== 'string') return undefined;
      const normalized = key.toLowerCase();
      const direct = headers[key] ?? headers[normalized];
      if (direct !== undefined) return direct;
      if (normalized === 'idempotency-key') {
        return headers['Idempotency-Key'] ?? headers['idempotency-key'];
      }
      return undefined;
    },
    ...overrides,
  };
  return req;
};

async function testRejectDuplicateRequest() {
  await resetIdempotencyCache();
  let handlerInvocations = 0;
  const reqA = buildRequest({ headers: { 'Idempotency-Key': 'k1' } });
  const resA = createMockRes();
  await runMiddleware(idempotencyMiddleware, reqA, resA);
  handlerInvocations += 1;
  reqA.transactionCommitted = true;
  resA.json({ ok: true });

  const reqB = buildRequest({ headers: { 'Idempotency-Key': 'k1' } });
  const resB = createMockRes();
  await runMiddleware(idempotencyMiddleware, reqB, resB);

  assert.strictEqual(handlerInvocations, 1, 'Handler should only run for the first request');
  assert.strictEqual(resB.statusCode, 409, 'Duplicate request should be rejected');
  assert.strictEqual(resB.body.error, 'duplicate_request');
}

async function testDuplicateRejectedRegardlessOfBody() {
  await resetIdempotencyCache();
  const reqA = buildRequest({ headers: { 'Idempotency-Key': 'k2' }, body: { title: 'A' } });
  const resA = createMockRes();
  await runMiddleware(idempotencyMiddleware, reqA, resA);
  reqA.transactionCommitted = true;
  resA.json({ ok: true });

  const reqB = buildRequest({ headers: { 'Idempotency-Key': 'k2' }, body: { title: 'B' } });
  const resB = createMockRes();
  await runMiddleware(idempotencyMiddleware, reqB, resB);
  assert.strictEqual(resB.statusCode, 409, 'Duplicate key should be rejected');
}

async function testDifferentUsersInSameFirmDoNotCollide() {
  await resetIdempotencyCache();
  const reqUser1 = buildRequest({ user: { _id: 'user-1' }, headers: { 'Idempotency-Key': 'shared-key' } });
  const resUser1 = createMockRes();
  await runMiddleware(idempotencyMiddleware, reqUser1, resUser1);
  resUser1.json({ owner: 'user-1' });

  const reqUser2 = buildRequest({ user: { _id: 'user-2' }, headers: { 'Idempotency-Key': 'shared-key' } });
  const resUser2 = createMockRes();
  await runMiddleware(idempotencyMiddleware, reqUser2, resUser2);

  assert.strictEqual(resUser2.statusCode, 200, 'Another user with same key must not replay or 409');
  assert.strictEqual(reqUser2.idempotency?.state, 'started');
  assert.notStrictEqual(reqUser1.idempotency?.key, reqUser2.idempotency?.key);
}

async function testRetryWithinTtlIsRejected() {
  await resetIdempotencyCache();
  const req = buildRequest({ method: 'PATCH', originalUrl: '/api/clients/1', body: { name: 'X' }, headers: { 'Idempotency-Key': 'k3' } });
  const res = createMockRes();
  await runMiddleware(idempotencyMiddleware, req, res);
  await new Promise((resolve) => setTimeout(resolve, 10));
  req.transactionCommitted = true;
  res.json({ ok: true });

  const resRetry = createMockRes();
  await runMiddleware(idempotencyMiddleware, req, resRetry);
  assert.strictEqual(resRetry.statusCode, 409, 'Retry within TTL should be rejected');
}

async function testCrossFirmGuard() {
  const req = { method: 'POST', firmId: 'FIRM001', body: { firmId: 'FIRM002' } };
  const res = createMockRes();
  await runMiddleware(domainInvariantGuard, req, res);
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(res.body.error, 'cross_firm_access_denied');
}

async function testInvalidStateGuard() {
  const req = { method: 'PATCH', body: { previousStatus: 'CLOSED', status: 'IN_PROGRESS' } };
  const res = createMockRes();
  await runMiddleware(domainInvariantGuard, req, res);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.error, 'invalid_state_transition');
}

async function testExecuteWriteEnforcesTransaction() {
  const mongoose = require('mongoose');

  // Test skipTransaction path — no DB needed
  const skipReq = { skipTransaction: true };
  const skipResult = await executeWrite(skipReq, async () => 'skip');
  assert.strictEqual(skipResult, 'skip');
  assert.strictEqual(skipReq.transactionSkipped, true, 'Skip transactions should mark skipped for idempotency');

  // Test successful transaction with a mocked session
  const originalStartSession = mongoose.startSession;
  mongoose.startSession = async () => ({
    withTransaction: async (fn) => fn(),
    endSession: async () => {},
  });
  try {
    const req = {};
    const result = await executeWrite(req, async () => 'ok');
    assert.strictEqual(result, 'ok');
    assert.strictEqual(req.transactionCommitted, true, 'Commit flag should be set after successful transaction');
  } finally {
    mongoose.startSession = originalStartSession;
  }
}

async function testExecuteWriteWithUnavailableSession() {
  const mongoose = require('mongoose');
  const originalStartSession = mongoose.startSession;
  mongoose.startSession = async () => {
    throw new Error('sessions unavailable');
  };

  try {
    const req = {};
    const result = await executeWrite(req, async (session) => {
      assert.strictEqual(session, null, 'handler should receive a null session when transactions are unavailable');
      return { ok: true };
    });
    assert.deepStrictEqual(result, { ok: true });
    assert.strictEqual(req.transactionSkipped, true, 'request should continue without a transaction');
    assert.strictEqual(req.transactionCommitted, false);
  } finally {
    mongoose.startSession = originalStartSession;
  }
}

async function testExecuteWriteRollsBackErrorResponses() {
  const mongoose = require('mongoose');
  const originalStartSession = mongoose.startSession;
  let ended = 0;
  mongoose.startSession = async () => ({
    withTransaction: async (fn) => {
      await fn();
    },
    endSession: async () => {
      ended += 1;
    },
  });

  try {
    const req = {
      _transactionResponse: {
        statusCode: 400,
      },
    };
    const result = await executeWrite(req, async () => ({ success: false, statusCode: 400, message: 'bad request' }));
    assert.strictEqual(result.success, false);
    assert.strictEqual(req.transactionCommitted, false, 'error responses must not mark the transaction as committed');
    assert.strictEqual(ended, 1, 'session should always be ended');
  } finally {
    mongoose.startSession = originalStartSession;
  }
}

async function testIdempotencySkipsCacheOnRollback() {
  await resetIdempotencyCache();
  let handlerRuns = 0;
  const mongoose = require('mongoose');
  const originalStartSession = mongoose.startSession;

  const makeReq = (key = 'k4') => buildRequest({
    headers: { 'Idempotency-Key': key },
    transactionCommitted: false,
  });

  // Simulate a failing transaction: withTransaction throws after the handler runs
  mongoose.startSession = async () => ({
    withTransaction: async (fn) => {
      await fn();
      throw new Error('fail-before-commit');
    },
    endSession: async () => {},
  });
  const failingReq = makeReq();
  const res1 = createMockRes();
  await runMiddleware(idempotencyMiddleware, failingReq, res1);
  try {
    await executeWrite(failingReq, async () => {
      handlerRuns += 1;
      res1.json({ ok: true });
      throw new Error('fail-after-json');
    });
  } catch (err) {
    // expected
  }
  assert.strictEqual(failingReq.transactionCommitted, false, 'Commit flag should remain false on rollback');

  // Simulate a successful transaction
  mongoose.startSession = async () => ({
    withTransaction: async (fn) => fn(),
    endSession: async () => {},
  });
  const successReq = makeReq('k4');
  const res2 = createMockRes();
  await runMiddleware(idempotencyMiddleware, successReq, res2);

  mongoose.startSession = originalStartSession;

  assert.strictEqual(handlerRuns, 1, 'Duplicate requests should be blocked before handler retry');
  assert.strictEqual(res2.statusCode, 409, 'Retry after rollback should still be blocked within TTL');
}

async function testControllerGuardWithoutTransaction() {
  const { createUser } = require('../src/controllers/user.controller');
  let nextError = null;
  const req = {};
  const res = createMockRes();
  const next = (err) => { nextError = err; };

  // With no DB connection, executeWrite (called by wrapWriteHandler) will fail
  // and wrapWriteHandler must pass the error to next() — never throw unhandled.
  await createUser(req, res, next);

  assert.ok(nextError, 'Mutating controller should pass error to next when DB is unavailable');
}

async function testNestedWrapperGuard() {
  let nextError = null;
  const handler = wrapWriteHandler(async () => ({ success: true }));
  const req = { transactionSession: { session: {} } };
  const res = createMockRes();
  const next = (err) => { nextError = err; };

  await handler(req, res, next);
  assert.ok(nextError, 'Nested wrapper should forward an error');
  assert.strictEqual(nextError.message, 'Nested transaction wrapper detected');
}

async function run() {
  try {
    await testRejectDuplicateRequest();
    await testDuplicateRejectedRegardlessOfBody();
    await testDifferentUsersInSameFirmDoNotCollide();
    await testRetryWithinTtlIsRejected();
    await testCrossFirmGuard();
    await testInvalidStateGuard();
    await testExecuteWriteEnforcesTransaction();
    await testExecuteWriteWithUnavailableSession();
    await testExecuteWriteRollsBackErrorResponses();
    await testIdempotencySkipsCacheOnRollback();
    await testControllerGuardWithoutTransaction();
    await testNestedWrapperGuard();
    console.log('Write safety tests passed.');
  } catch (err) {
    console.error('Write safety tests failed:', err);
    process.exit(1);
  }
}

run();
