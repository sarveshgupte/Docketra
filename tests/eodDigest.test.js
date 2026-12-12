#!/usr/bin/env node
'use strict';

const assert = require('assert');
const mongoose = require('mongoose');
const Firm = require('../src/models/Firm.model');
const User = require('../src/models/User.model');
const EodDigest = require('../src/models/EodDigest.model');
const AiAuditLog = require('../src/models/AiAuditLog.model');
const { normalizeFirmSettings } = require('../src/services/adminController.service');
const adminSchemas = require('../src/schemas/admin.routes.schema');
const userSchemas = require('../src/schemas/user.routes.schema');
const dashboardSchemas = require('../src/schemas/dashboard.routes.schema');
const { mapUserResponse } = require('../src/mappers/user.mapper');
const {
  resolveEffectiveManager,
  getDirectReportsForManager,
} = require('../src/utils/hierarchy.utils');
const {
  runFirmGeminiTask,
} = require('../src/services/ai/geminiTask.service');
const {
  ZERO_ACTIVITY_STATUS_TEXT,
  getIstWindow,
  buildDigestNarrative,
  formatDigestForWhatsapp,
  buildDigestEmailHtml,
  getEodDigestsForViewer,
} = require('../src/services/eodDigest.service');

async function run() {
  console.log('Running eodDigest.test.js...');

  // 1. Firm & User schemas + validation defaults
  const firmDoc = new Firm({ firmId: 'FIRM901', firmSlug: 'firm-901', name: 'Lex Advisors' });
  assert.strictEqual(firmDoc.settings.firm.eodDigestEnabled, true);
  assert.strictEqual(firmDoc.settings.firm.eodDigestTime, '19:00');
  assert.strictEqual(firmDoc.settings.firm.skipWeekends, true);

  const normalizedSettings = normalizeFirmSettings({
    eodDigestEnabled: false,
    eodDigestTime: '20:15',
    skipWeekends: false,
  });
  assert.strictEqual(normalizedSettings.eodDigestEnabled, false);
  assert.strictEqual(normalizedSettings.eodDigestTime, '20:15');
  assert.strictEqual(normalizedSettings.skipWeekends, false);

  const validFirmUpdate = adminSchemas['PUT /firm-settings'].body.safeParse({
    firm: { eodDigestEnabled: true, eodDigestTime: '18:45', skipWeekends: true },
  });
  assert.strictEqual(validFirmUpdate.success, true);

  const invalidTimeUpdate = adminSchemas['PUT /firm-settings'].body.safeParse({
    firm: { eodDigestTime: '25:99' },
  });
  assert.strictEqual(invalidTimeUpdate.success, false);

  assert.ok(User.schema.path('reportsTo'), 'User schema must define reportsTo');
  assert.ok(EodDigest.schema.path('metrics.docketsMoved'), 'EodDigest schema must define metrics.docketsMoved');

  const mappedUser = mapUserResponse({
    _id: new mongoose.Types.ObjectId(),
    xID: 'X000010',
    name: 'Asha Staff',
    email: 'asha@firm.com',
    role: 'USER',
    status: 'active',
    isActive: true,
    reportsTo: new mongoose.Types.ObjectId('507f1f77bcf86cd799439011'),
  });
  assert.strictEqual(String(mappedUser.reportsTo), '507f1f77bcf86cd799439011');

  assert.strictEqual(
    userSchemas['PATCH /:id/reporting'].body.safeParse({ reportsTo: null }).success,
    true
  );
  assert.strictEqual(
    dashboardSchemas['GET /eod-digests'].query.safeParse({ scope: 'firm', dateKey: '2026-12-12' }).success,
    true
  );

  // 2. Reporting hierarchy resolution & access control
  const firmId = new mongoose.Types.ObjectId();
  const otherFirmId = new mongoose.Types.ObjectId();
  const primaryAdmin = { _id: new mongoose.Types.ObjectId(), firmId, xID: 'X000001', name: 'Partner One', role: 'PRIMARY_ADMIN', isPrimaryAdmin: true, status: 'active', isActive: true };
  const adminA = { _id: new mongoose.Types.ObjectId(), firmId, xID: 'X000002', name: 'Admin A', role: 'ADMIN', status: 'active', isActive: true };
  const managerM = { _id: new mongoose.Types.ObjectId(), firmId, xID: 'X000003', name: 'Manager M', role: 'MANAGER', status: 'active', isActive: true };
  const userDefault = { _id: new mongoose.Types.ObjectId(), firmId, xID: 'X000004', name: 'Staff Default', role: 'USER', status: 'active', isActive: true, reportsTo: null };
  const userUnderManager = { _id: new mongoose.Types.ObjectId(), firmId, xID: 'X000005', name: 'Staff Direct', role: 'USER', status: 'active', isActive: true, reportsTo: managerM._id };
  const userCrossFirm = { _id: new mongoose.Types.ObjectId(), firmId, xID: 'X000006', name: 'Staff Bad Ref', role: 'USER', status: 'active', isActive: true, reportsTo: new mongoose.Types.ObjectId() };
  const inactiveAdmin = { _id: new mongoose.Types.ObjectId(), firmId, xID: 'X000007', name: 'Disabled Admin', role: 'ADMIN', status: 'disabled', isActive: false };
  const foreignUser = { _id: new mongoose.Types.ObjectId(), firmId: otherFirmId, xID: 'X000099', name: 'Other Firm', role: 'ADMIN', status: 'active', isActive: true };

  const firmUsersWithAdmin = [primaryAdmin, adminA, managerM, userDefault, userUnderManager, userCrossFirm, inactiveAdmin, foreignUser];

  // Explicit active reportsTo wins
  assert.deepStrictEqual(
    resolveEffectiveManager(userUnderManager, firmUsersWithAdmin).map((u) => u.xID),
    ['X000003']
  );
  // USER without valid reportsTo falls back to active ADMIN
  assert.deepStrictEqual(
    resolveEffectiveManager(userDefault, firmUsersWithAdmin).map((u) => u.xID),
    ['X000002']
  );
  // Cross-firm/missing reportsTo falls back to active ADMIN
  assert.deepStrictEqual(
    resolveEffectiveManager(userCrossFirm, firmUsersWithAdmin).map((u) => u.xID),
    ['X000002']
  );
  // ADMIN without reportsTo routes to PRIMARY_ADMIN
  assert.deepStrictEqual(
    resolveEffectiveManager(adminA, firmUsersWithAdmin).map((u) => u.xID),
    ['X000001']
  );
  // USER without active ADMIN falls back to PRIMARY_ADMIN
  const firmUsersNoAdmin = [primaryAdmin, managerM, userDefault];
  assert.deepStrictEqual(
    resolveEffectiveManager(userDefault, firmUsersNoAdmin).map((u) => u.xID),
    ['X000001']
  );

  // Direct reports count eligibility
  assert.deepStrictEqual(
    getDirectReportsForManager(managerM, firmUsersWithAdmin).map((u) => u.xID),
    ['X000005']
  );
  assert.strictEqual(getDirectReportsForManager(userDefault, firmUsersWithAdmin).length, 0);

  // 3. IST business day window math
  const utc1330 = new Date('2026-12-11T13:30:00.000Z'); // 19:00 IST (Friday)
  const istFri = getIstWindow(utc1330);
  assert.strictEqual(istFri.dateKey, '2026-12-11');
  assert.strictEqual(istFri.currentHHmm, '19:00');
  assert.strictEqual(istFri.isWeekend, false);

  const utc1835Sat = new Date('2026-12-11T18:35:00.000Z'); // 00:05 IST (Saturday)
  const istSat = getIstWindow(utc1835Sat);
  assert.strictEqual(istSat.dateKey, '2026-12-12');
  assert.strictEqual(istSat.isWeekend, true);

  // 4. Gemini wrapper & graceful skip when API key is absent
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const origFirmFindById = Firm.findById;
  const origAiAuditCreate = AiAuditLog.create;
  try {
    delete process.env.GEMINI_API_KEY;
    Firm.findById = () => ({ select: () => ({ lean: async () => ({ _id: firmId, aiConfig: {} }) }) });
    AiAuditLog.create = async () => ({});

    const missingKeyRes = await runFirmGeminiTask({
      firmId,
      feature: 'eod_digest',
      prompt: '{"test":true}',
    });
    assert.strictEqual(missingKeyRes.ok, false);
    assert.strictEqual(missingKeyRes.skipped, true);
    assert.strictEqual(missingKeyRes.reason, 'missing_gemini_api_key');

    process.env.GEMINI_API_KEY = 'fake-test-key';
    const quotaFailRes = await runFirmGeminiTask({
      firmId,
      feature: 'eod_digest',
      prompt: '{"test":true}',
      aiClient: {
        generateStructuredJson: async () => {
          const err = new Error('Quota hit');
          err.status = 429;
          err.code = 'AI_PROVIDER_REQUEST_FAILED';
          throw err;
        },
      },
    });
    assert.strictEqual(quotaFailRes.ok, false);
    assert.strictEqual(quotaFailRes.skipped, true);
  } finally {
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    Firm.findById = origFirmFindById;
    AiAuditLog.create = origAiAuditCreate;
  }

  // 5. Digest narrative (Gemini vs deterministic fallback) + WhatsApp formatting + HTML
  const sampleMetrics = {
    activeTeamMembers: 1,
    totalTeamMembers: 2,
    docketsMoved: 3,
    totalActivityEvents: 4,
    awaitingCheckerReview: 2,
    returnedMultipleTimesCount: 1,
    dueWithin3DaysCount: 1,
  };
  const sampleActiveUsers = [
    {
      userId: String(userUnderManager._id),
      xID: 'X000005',
      name: 'Staff Direct',
      eventsCount: 4,
      docketsMoved: 3,
      highlights: ['DCK-101: Moved to QC_PENDING'],
    },
  ];
  const sampleZeroUsers = [
    {
      userId: String(userDefault._id),
      xID: 'X000004',
      name: 'Staff Default',
      statusText: ZERO_ACTIVITY_STATUS_TEXT,
    },
  ];
  const sampleAttention = [
    {
      caseId: 'DCK-101',
      caseNumber: 'DOCKET-101',
      title: 'Annual AOC-4 Filing',
      reason: 'Returned 2x • Due 2026-12-13',
      returnCount: 2,
      assigneeXID: 'X000005',
    },
  ];

  // Fallback path when Gemini skipped
  const fallbackNarrative = await buildDigestNarrative({
    firmId,
    metrics: sampleMetrics,
    activeUsers: sampleActiveUsers,
    attentionItems: sampleAttention,
    dateKey: '2026-12-11',
    runGeminiTask: async () => ({ ok: false, skipped: true, reason: 'quota_hit', data: null }),
  });
  assert.strictEqual(fallbackNarrative.narrativeSource, 'fallback');
  assert.ok(fallbackNarrative.narrative.executiveSummary.includes('1 of 2 active team members'));

  // Gemini path (ignores hallucinated userId, preserves valid active user)
  const geminiNarrative = await buildDigestNarrative({
    firmId,
    metrics: sampleMetrics,
    activeUsers: sampleActiveUsers,
    attentionItems: sampleAttention,
    dateKey: '2026-12-11',
    runGeminiTask: async () => ({
      ok: true,
      skipped: false,
      data: {
        executiveSummary: 'Staff Direct moved 3 dockets today with 2 awaiting checker review.',
        attentionHighlights: ['DOCKET-101 returned twice and due 2026-12-13.'],
        userSummaries: [
          { userId: String(userUnderManager._id), readableSummary: 'Moved 3 dockets including DOCKET-101 into QC review.' },
          { userId: 'hallucinated-id', readableSummary: 'Should be ignored.' },
        ],
      },
    }),
  });
  assert.strictEqual(geminiNarrative.narrativeSource, 'gemini');
  assert.strictEqual(geminiNarrative.narrative.userSummaries.length, 1);
  assert.strictEqual(geminiNarrative.narrative.userSummaries[0].userId, String(userUnderManager._id));

  const digestForDisplay = {
    dateKey: '2026-12-11',
    scope: 'DIRECT',
    metrics: sampleMetrics,
    activeUsers: [{ ...sampleActiveUsers[0], readableSummary: geminiNarrative.narrative.userSummaries[0].readableSummary }],
    zeroActivityUsers: sampleZeroUsers,
    narrative: geminiNarrative.narrative,
  };
  const whatsappText = formatDigestForWhatsapp(digestForDisplay, 'Lex Advisors');
  assert.ok(whatsappText.includes('*Lex Advisors — EOD Digest (2026-12-11)*'));
  assert.ok(whatsappText.includes('*Team Active:* 1/2'));
  assert.ok(whatsappText.includes('*No Docket Updates Logged Today (1)*: Staff Default'));

  const html = buildDigestEmailHtml(digestForDisplay, { firmName: 'Lex Advisors', managerName: 'Manager M' });
  assert.ok(html.includes('End-of-Day Manager Digest'));
  assert.ok(html.includes(ZERO_ACTIVITY_STATUS_TEXT));

  // 6. Access guard check: user with 0 direct reports gets 403
  const origUserFind = User.find;
  try {
    Firm.findById = () => ({ select: () => ({ lean: async () => ({ _id: firmId, name: 'Lex Advisors', settings: {} }) }) });
    User.find = () => ({ select: () => ({ lean: async () => firmUsersWithAdmin }) });

    await assert.rejects(
      () => getEodDigestsForViewer({ firmId, user: userDefault }),
      (err) => err.statusCode === 403
    );

    await assert.rejects(
      () => getEodDigestsForViewer({ firmId, user: managerM, scope: 'FIRM' }),
      (err) => err.statusCode === 403
    );
  } finally {
    Firm.findById = origFirmFindById;
    User.find = origUserFind;
  }

  console.log('✓ All eodDigest tests passed');
}

run().catch((error) => {
  console.error('eodDigest.test.js failed:', error);
  process.exit(1);
});
