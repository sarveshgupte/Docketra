#!/usr/bin/env node
'use strict';

const assert = require('assert');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'ci-placeholder-test-secret-key-that-is-at-least-32-chars';
process.env.FRONTEND_URL = 'https://docketshq.com';
process.env.STORAGE_TOKEN_SECRET = process.env.STORAGE_TOKEN_SECRET || 'test-storage-token-secret-32chars!!';

async function testRealMongooseSignupSessionValidation() {
  const SignupSession = require('../src/models/SignupSession.model');
  const fakeSession = new mongoose.Types.ObjectId();

  // Verify array wrapping passes validation without treating options as a 2nd document
  const validDoc = {
    name: 'Sarvesh Gupte',
    email: 'guptesarvesh@gmail.com',
    firmName: 'Gupte OPC',
    passwordHash: '$2b$10$hash',
    phone: '9820198201',
    provider: 'manual',
    otpHash: '$2b$10$otphash',
    otpExpiresAt: new Date(Date.now() + 600000),
  };
  const instance = new SignupSession(validDoc);
  await instance.validate();

  const optionAsDoc = new SignupSession({ session: fakeSession });
  let threw = false;
  try {
    await optionAsDoc.validate();
  } catch (err) {
    threw = err?.name === 'ValidationError';
  }
  assert.ok(threw, 'Passing { session } as a non-array doc must fail SignupSession schema validation');
}

async function testSignupVerifyAutoLoginCookiesAndSetupRedirect() {
  const createAuthSignupService = require('../src/services/authSignup.service');
  const userId = new mongoose.Types.ObjectId();
  const cookiesSet = [];
  const res = {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  const fakeSession = {
    withTransaction: async (fn) => fn(),
    endSession: async () => {},
  };

  const service = createAuthSignupService({
    signupService: {
      verifyOtp: async () => ({
        success: true,
        message: 'Signup successful',
        token: 'raw-jwt',
        userId,
        xid: 'X000001',
        firmSlug: 'gupte-opc',
        firmUrl: 'https://docketra-cug.web.app/gupte-opc/login',
        redirectPath: '/app/firm/gupte-opc/setup',
        welcomeEmailSent: true,
      }),
    },
    getSession: () => null,
    mongoose: { startSession: async () => fakeSession },
    User: {
      findOne: () => ({ session: async () => null }),
      findById: async (id) => ({ _id: id, xID: 'X000001', firmSlug: 'gupte-opc' }),
    },
    buildSuccessfulLoginPayload: async () => ({
      accessToken: 'acc-cookie-val',
      refreshToken: 'ref-cookie-val',
      user: { xID: 'X000001', firmSlug: 'gupte-opc', role: 'PRIMARY_ADMIN', isSetupComplete: false },
    }),
    setAuthCookies: (_res, tokens) => cookiesSet.push(tokens),
  });

  await service.signupVerify({ body: { email: 'guptesarvesh@gmail.com', otp: '123456' } }, res);
  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(res.body.data.autoSignedIn, true);
  assert.strictEqual(res.body.data.redirectPath, '/app/firm/gupte-opc/setup');
  assert.strictEqual(res.body.data.accessToken, undefined, 'Raw tokens must never leak into JSON body');
  assert.strictEqual(cookiesSet.length, 1);
  assert.strictEqual(cookiesSet[0].accessToken, 'acc-cookie-val');
}

async function testWelcomeEmailUsesFirmSlugAndOrigin() {
  const sendWelcomeEmailPath = require.resolve('../src/services/email/sendWelcomeEmail');
  const emailServicePath = require.resolve('../src/services/email.service');
  const captured = [];
  require.cache[emailServicePath] = {
    id: emailServicePath,
    filename: emailServicePath,
    loaded: true,
    exports: {
      sendEmail: async (mailOptions) => {
        captured.push(mailOptions);
        return { success: true };
      },
    },
  };
  delete require.cache[sendWelcomeEmailPath];
  const { sendWelcomeEmail } = require('../src/services/email/sendWelcomeEmail');

  await sendWelcomeEmail({
    email: 'admin@gupte.in',
    name: 'Sarvesh',
    xid: 'X000001',
    firmId: '65f1a2b3c4d5e6f7a8b9c0d1',
    firmSlug: 'gupte-opc',
    role: 'PRIMARY_ADMIN',
    req: { headers: { origin: 'https://docketra-cug.web.app' } },
  });

  assert.strictEqual(captured.length, 1);
  assert.ok(captured[0].text.includes('https://docketra-cug.web.app/app/firm/gupte-opc/dashboard'));
  assert.ok(captured[0].text.includes('https://docketra-cug.web.app/app/firm/gupte-opc/settings/firm'));
  assert.ok(!captured[0].text.includes('65f1a2b3c4d5e6f7a8b9c0d1'), 'Welcome URL must use firmSlug, never ObjectId');
}

async function testStorageOAuthCallbackNotShadowedByApiMiddleware() {
  const { mountTenantRoutes } = require('../src/app/routes/mountTenantRoutes');
  const app = express();
  const noopRouter = express.Router();
  const storageRouter = express.Router();
  storageRouter.get('/google/callback', (_req, res) => res.status(200).json({ reachedCallback: true }));

  const failAuth = (_req, res) => res.status(401).json({ success: false, code: 'UNAUTHORIZED' });
  const passThrough = (_req, _res, next) => next();

  const routerNames = [
    'userRoutes', 'selfUserRoutes', 'taskRoutes', 'complianceCalendarRoutes', 'caseRoutes',
    'docketRoutes', 'docketSessionRoutes', 'attachmentRoutes', 'searchRoutes', 'worklistRoutes',
    'clientApprovalRoutes', 'clientRoutes', 'crmClientRoutes', 'leadRoutes', 'formRoutes',
    'landingPageRoutes', 'dealRoutes', 'invoiceRoutes', 'reportsRoutes', 'insightsRoutes',
    'firmMetricsRoutes', 'aiRoutes', 'firmStorageRoutes', 'filesRoutes', 'tenantRoutes',
    'docketFileStorageRoutes', 'notificationsRoutes', 'teamRoutes', 'bulkUploadRoutes',
    'productUpdateRoutes', 'feedbackRoutes', 'settingsRoutes', 'knowledgeItemRoutes',
    'emailCaptureRoutes', 'documentItemRoutes', 'clientPortalRoutes', 'docketExceptionRoutes',
    'docketEffortRoutes', 'subscriptionRoutes', 'mcaComplianceRoutes',
  ];
  const deps = {
    writeGuardChain: passThrough,
    authenticate: failAuth,
    firmContext: passThrough,
    requireTenant: passThrough,
    tenantThrottle: passThrough,
    invariantGuard: () => passThrough,
    authLimiter: passThrough,
    tenantScopedApiAccess: [failAuth],
    adminTenantScopedApiAccess: [failAuth],
    adminAuditTrail: () => passThrough,
    storageRoutes: storageRouter,
  };
  for (const name of routerNames) deps[name] = noopRouter;

  mountTenantRoutes(app, deps);

  const res = await request(app).get('/api/storage/google/callback?state=abc');
  assert.strictEqual(res.status, 200, 'GET /api/storage/google/callback must bypass /api catch-all authenticate middleware');
  assert.strictEqual(res.body.reachedCallback, true);
}

async function run() {
  await testRealMongooseSignupSessionValidation();
  await testSignupVerifyAutoLoginCookiesAndSetupRedirect();
  await testWelcomeEmailUsesFirmSlugAndOrigin();
  await testStorageOAuthCallbackNotShadowedByApiMiddleware();
  console.log('✓ workspaceSignupOnboardingRegressions.test.js passed');
}

run().catch((err) => {
  console.error('❌ workspaceSignupOnboardingRegressions failed:', err);
  process.exit(1);
});
