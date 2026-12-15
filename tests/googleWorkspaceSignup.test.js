#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { signGoogleState, parseGoogleState, peekGoogleStateRouting } = require('../src/services/authGoogle.service');
const authRoutesSchema = require('../src/schemas/auth.routes.schema');

process.env.JWT_SECRET = 'ci-placeholder-test-secret-key-that-is-at-least-32-chars';

// 1. Verify signGoogleState and parseGoogleState preserve workspace signup payload
const statePayload = {
  nonce: '12345',
  intent: 'signup',
  mode: 'workspace_signup',
  firmSlug: null,
  setupToken: null,
  firmName: 'Apex Law & Associates',
  phone: '9876543210',
  agreedToPilotTerms: true,
  issuedAt: Date.now(),
};

const signedState = signGoogleState(statePayload);
assert.ok(typeof signedState === 'string' && signedState.includes('.'), 'State must be signed with HMAC signature');
const parsed = parseGoogleState(signedState);
assert.deepStrictEqual(parsed.intent, 'signup', 'State intent must match');
assert.deepStrictEqual(parsed.mode, 'workspace_signup', 'State mode must match');
assert.deepStrictEqual(parsed.firmName, 'Apex Law & Associates', 'Firm name must be preserved');
assert.deepStrictEqual(parsed.phone, '9876543210', 'Phone must be preserved');
assert.deepStrictEqual(parsed.agreedToPilotTerms, true, 'Terms agreement must be preserved');

// SEC-07: Verify parseGoogleState rejects forged and tampered signatures with timingSafeEqual
const [payloadPart, sigPart] = signedState.split('.');
const tamperedSig = sigPart.slice(0, -1) + (sigPart.slice(-1) === 'a' ? 'b' : 'a');
assert.strictEqual(parseGoogleState(`${payloadPart}.${tamperedSig}`), null, 'Tampered signature must be rejected');
assert.strictEqual(parseGoogleState(`${payloadPart}.${sigPart}extra`), null, 'Mismatched length signature must be rejected');
assert.strictEqual(parseGoogleState(`${payloadPart}`), null, 'Missing signature must be rejected');
assert.strictEqual(parseGoogleState(null), null, 'Null state must be rejected');

// 2. Verify auth routes schema for GET /google/start and POST /google/complete-signup
const startSchema = authRoutesSchema['GET /google/start'];
assert.ok(startSchema, 'GET /google/start schema must exist');
const validStartQuery = startSchema.query.parse({
  intent: 'signup',
  firmName: 'Apex Legal',
  phone: '9876543210',
  returnTo: 'https://docketshq.com',
  frontendUrl: 'https://docketra-cug.web.app',
});
assert.strictEqual(validStartQuery.intent, 'signup');
assert.strictEqual(validStartQuery.firmName, 'Apex Legal');
assert.strictEqual(validStartQuery.returnTo, 'https://docketshq.com', 'returnTo must not be stripped by GET /google/start schema');
assert.strictEqual(validStartQuery.frontendUrl, 'https://docketra-cug.web.app', 'frontendUrl must not be stripped by GET /google/start schema');

// Verify peekGoogleStateRouting enforces allowlist for unverified routing hints
const routingState = signGoogleState({
  returnOrigin: 'https://docketra-cug.web.app',
  targetBackendUrl: 'https://docketshq-api-cug-1078507569854.us-central1.run.app',
  issuedAt: Date.now(),
});
assert.deepStrictEqual(peekGoogleStateRouting(routingState), {
  returnOrigin: 'https://docketra-cug.web.app',
  targetBackendUrl: 'https://docketshq-api-cug-1078507569854.us-central1.run.app',
});
const evilRoutingState = signGoogleState({
  returnOrigin: 'https://evil.example.com',
  targetBackendUrl: 'https://evil-api.example.com',
});
assert.deepStrictEqual(peekGoogleStateRouting(evilRoutingState), {
  returnOrigin: null,
  targetBackendUrl: null,
});

const completeSignupSchema = authRoutesSchema['POST /google/complete-signup'];
assert.ok(completeSignupSchema, 'POST /google/complete-signup schema must exist');
const validCompleteBody = completeSignupSchema.body.parse({
  googlePendingToken: signedState,
  firmName: 'Apex Legal',
  phone: '9876543210',
  agreedToPilotTerms: true,
});
assert.strictEqual(validCompleteBody.firmName, 'Apex Legal');

// 3. Verify Frontend Signup.jsx includes Google auth button and handler
const signupSource = fs.readFileSync(path.join(__dirname, '../ui/src/pages/marketing/Signup.jsx'), 'utf8');
assert.ok(signupSource.includes('handleGoogleSignup'), 'Signup.jsx must define handleGoogleSignup handler');
assert.ok(signupSource.includes('Create account with Google'), 'Signup.jsx must render "Create account with Google" CTA');
assert.ok(signupSource.includes('auth/google/start'), 'Signup.jsx must initiate auth at /auth/google/start');

// 4. Verify Frontend OAuthPostAuthPage.jsx handles signup_pending
const postAuthSource = fs.readFileSync(path.join(__dirname, '../ui/src/pages/OAuthPostAuthPage.jsx'), 'utf8');
assert.ok(postAuthSource.includes("mode === 'signup_pending'"), 'OAuthPostAuthPage must handle signup_pending mode');
assert.ok(postAuthSource.includes('completeGoogleSignup'), 'OAuthPostAuthPage must call completeGoogleSignup');
assert.ok(postAuthSource.includes('Name your workspace'), 'OAuthPostAuthPage must render workspace naming UI');

// 5. Verify Frontend auth.api.js defines completeGoogleSignup
const authApiSource = fs.readFileSync(path.join(__dirname, '../ui/src/api/auth.api.js'), 'utf8');
assert.ok(authApiSource.includes('completeGoogleSignup:'), 'auth.api.js must export completeGoogleSignup');
assert.ok(authApiSource.includes('/auth/google/complete-signup'), 'auth.api.js must call /auth/google/complete-signup');

// 6. Verify backend authGoogle.service.js + auth.controller.js use canonical tenant resolution
const authGoogleServiceSource = fs.readFileSync(path.join(__dirname, '../src/services/authGoogle.service.js'), 'utf8');
const authControllerSource = fs.readFileSync(path.join(__dirname, '../src/controllers/auth.controller.js'), 'utf8');
assert.ok(authGoogleServiceSource.includes('resolveTenantBySlug(resolvedFirmSlug)'), 'authGoogle.service.js must resolve tenant by slug for Google login');
assert.ok(authGoogleServiceSource.includes('resolveCanonicalTenantForUser(existingUser)'), 'authGoogle.service.js must resolve tenant for existing users during Google OAuth');
assert.ok(authGoogleServiceSource.includes('tenantScopedUserQuery'), 'authGoogle.service.js must query user using tenant candidate IDs');
assert.ok(authControllerSource.includes('createAuthGoogleHandlers('), 'auth.controller.js must wire authGoogleHandlers');

// 7. Verify email.service.js customizes welcome email for Google OAuth users
const emailServiceSource = fs.readFileSync(path.join(__dirname, '../src/services/email.service.js'), 'utf8');
assert.ok(emailServiceSource.includes("authProvider === 'google'"), 'email.service.js must differentiate Google auth login instructions');

console.log('✅ googleWorkspaceSignup.test.js passed successfully!');
