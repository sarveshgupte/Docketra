import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hasIdempotencyKeyHeader, isNetworkRetryEligible } from '../src/utils/apiRetryPolicy.js';

const isUiCwd = path.basename(process.cwd()) === 'ui';
const apiPath = isUiCwd
  ? path.resolve(process.cwd(), 'src/services/api.js')
  : path.resolve(process.cwd(), 'ui/src/services/api.js');
const apiSource = fs.readFileSync(apiPath, 'utf8');

// Safe read methods remain retry-eligible by default
for (const method of ['get', 'GET', 'head', 'options']) {
  assert.equal(isNetworkRetryEligible({ method }), true, `${method} must allow network retry`);
}

// Mutating methods without caller idempotency opt-in must never auto-retry on timeout/network drop
for (const method of ['post', 'POST', 'put', 'patch', 'delete']) {
  assert.equal(
    isNetworkRetryEligible({ method, metadata: { callerIdempotent: false } }),
    false,
    `${method} without explicit caller idempotency must not retry`
  );
  assert.equal(
    isNetworkRetryEligible({ method }),
    false,
    `${method} with missing metadata must not retry`
  );
}

// Explicit caller Idempotency-Key or retrySafe opt-in allows safe replay
assert.equal(isNetworkRetryEligible({ method: 'post', metadata: { callerIdempotent: true } }), true);
assert.equal(isNetworkRetryEligible({ method: 'put', metadata: { retrySafe: true } }), true);

// Explicit opt-out blocks even GET retries
assert.equal(isNetworkRetryEligible({ method: 'get', metadata: { retryOnNetworkError: false } }), false);

// Header detection supports both plain objects and AxiosHeaders-like Maps
assert.equal(hasIdempotencyKeyHeader({ 'Idempotency-Key': 'abc-123' }), true);
assert.equal(hasIdempotencyKeyHeader({ 'idempotency-key': '' }), false);
assert.equal(hasIdempotencyKeyHeader(new Headers({ 'Idempotency-Key': 'uuid-1' })), true);

// Ensure api.js captures callerIdempotent before auto-injecting Idempotency-Key and guards !hasResponse retries
assert.ok(apiSource.includes('config.metadata.callerIdempotent === undefined'));
assert.ok(apiSource.includes('const retryAllowed = isNetworkRetryEligible(originalRequest);'));
assert.ok(apiSource.includes('if (retryAllowed) {'));
assert.ok(apiSource.includes('Refresh to check if your change saved before trying again.'));

console.log('apiNetworkRetryPolicy.test.mjs passed');
