#!/usr/bin/env node
'use strict';

const assert = require('assert');
const { Readable } = require('stream');
const Case = require('../src/models/Case.model');
const Client = require('../src/models/Client.model');
const Firm = require('../src/models/Firm.model');
const FirmStorage = require('../src/models/FirmStorage.model');
const {
  normalizeChecklistItem,
  toClientFacingChecklist,
} = require('../src/services/clientRequestChecklist.service');
const { normalizeFirmSettings } = require('../src/services/adminController.service');
const adminSchemas = require('../src/schemas/admin.routes.schema');
const { serializeDocketDetailDto } = require('../src/serializers/docketDetail.serializer');
const { enqueueChecklistPreCheck } = require('../src/queues/documentAnalysis.queue');
const {
  streamToBoundedBuffer,
  normalizeVerificationResult,
  runChecklistItemPreCheck,
} = require('../src/services/aiDocumentPreCheck.service');
const { googleDriveService } = require('../src/services/googleDrive.service');
const { clientProfileStorageService } = require('../src/services/clientProfileStorage.service');

async function run() {
  console.log('Running aiDocumentPreCheck.test.js...');

  // 1. Checklist item normalization + Case schema persistence + client portal omission
  const normalizedItem = normalizeChecklistItem({
    id: 'chk-1',
    title: 'PAN Card',
    status: 'submitted',
    uploadedFileName: 'pan_scan.pdf',
    aiVerification: {
      status: 'FLAGGED',
      detectedDocType: 'PAN Card',
      entityMatch: false,
      isSigned: null,
      issues: ['PAN number does not match client record ABCDE1234F'],
      checkedAt: '2026-12-11T10:00:00.000Z',
    },
  }, 0);
  assert.strictEqual(normalizedItem.aiVerification.status, 'FLAGGED');
  assert.strictEqual(normalizedItem.aiVerification.entityMatch, false);
  assert.strictEqual(normalizedItem.aiVerification.issues.length, 1);

  const publicChecklist = toClientFacingChecklist([normalizedItem]);
  assert.strictEqual(publicChecklist[0].aiVerification, undefined, 'Public upload checklist must omit internal AI verification metadata');

  const docketDto = serializeDocketDetailDto({
    caseObject: { caseId: 'DCK-1', checklist: [normalizedItem] },
  });
  assert.strictEqual(docketDto.checklist[0].aiVerification.status, 'FLAGGED');

  const checklistPath = Case.schema.path('checklist');
  assert.ok(checklistPath.schema.path('aiVerification'), 'Case.checklist item schema must define aiVerification');

  // 2. Firm Settings default true and opt-out support
  const firmDefaults = new Firm({ firmId: 'FIRM900', firmSlug: 'firm-900', name: 'Test Firm' });
  assert.strictEqual(firmDefaults.settings.firm.aiVerificationEnabled, true, 'Firm aiVerificationEnabled must default to true');
  assert.strictEqual(normalizeFirmSettings({}).aiVerificationEnabled, true);
  assert.strictEqual(normalizeFirmSettings({ aiVerificationEnabled: false }).aiVerificationEnabled, false);
  assert.doesNotThrow(() => adminSchemas['PUT /firm-settings'].body.parse({ firm: { aiVerificationEnabled: false } }));

  // 3. Queue fallback without Redis
  if (!process.env.REDIS_URL) {
    const res = await enqueueChecklistPreCheck({
      firmId: '507f1f77bcf86cd799439011',
      caseId: 'DCK-1',
      checklistItemId: 'chk-1',
      driveFileId: 'drive-1',
      mimeType: 'application/pdf',
    });
    assert.strictEqual(res.queued, false);
  }

  // 4. Memory-only stream helper & normalization
  const memBuf = await streamToBoundedBuffer(Readable.from([Buffer.from('%PDF-1.4'), Buffer.from(' hello')]), 1024);
  assert.strictEqual(memBuf.toString('utf8'), '%PDF-1.4 hello');
  await assert.rejects(
    () => streamToBoundedBuffer(Readable.from([Buffer.alloc(200)]), 100),
    (err) => err.code === 'FILE_TOO_LARGE'
  );
  const unreadNorm = normalizeVerificationResult({ status: 'UNREADABLE', issues: [] });
  assert.strictEqual(unreadNorm.status, 'UNREADABLE');
  assert.ok(unreadNorm.issues.length > 0);

  // 5. End-to-end mocked worker runChecklistItemPreCheck
  const origFirmFindById = Firm.findById;
  const origFirmStorageFindOne = FirmStorage.findOne;
  const origCaseFindOne = Case.findOne;
  const origClientFindOne = Client.findOne;
  const origGetClientProfile = clientProfileStorageService.getClientProfile;
  const origDownloadFile = googleDriveService.downloadFile;
  const origFetch = global.fetch;
  const origGeminiKey = process.env.GEMINI_API_KEY;

  let persistedCase = null;
  let capturedGeminiBody = null;

  try {
    const firmId = '507f1f77bcf86cd799439011';
    let firmEnabled = true;

    Firm.findById = () => ({
      select: () => ({
        lean: async () => ({ _id: firmId, settings: { firm: { aiVerificationEnabled: firmEnabled } } }),
      }),
    });
    FirmStorage.findOne = () => ({ lean: async () => null });

    const makeCaseDoc = () => ({
      firmId,
      caseId: 'DCK-2026-0001',
      clientId: 'C000001',
      clientName: 'Acme Compliance Pvt Ltd',
      checklist: [
        {
          id: 'chk-pan',
          title: 'Company PAN Card',
          description: 'Clear copy of company PAN',
          required: true,
          status: 'submitted',
          uploadedAttachmentId: 'cf-1',
          uploadedFileName: 'acme-pan.pdf',
          aiVerification: { status: 'PENDING', issues: [] },
        },
      ],
      async save() {
        persistedCase = this;
        return this;
      },
    });

    Case.findOne = (query) => {
      const doc = makeCaseDoc();
      return {
        ...doc,
        select: () => ({
          lean: async () => makeCaseDoc(),
        }),
        then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
      };
    };

    Client.findOne = () => ({
      select: () => ({
        lean: async () => ({
          firmId,
          clientId: 'C000001',
          businessName: 'Acme Compliance Private Limited',
          PAN: 'AAACA1234B',
          CIN: 'U74999MH2020PTC123456',
          profileRef: { objectKey: 'clients/C000001/profile.json' },
        }),
      }),
    });
    clientProfileStorageService.getClientProfile = async () => ({
      profile: {
        legalName: 'Acme Compliance Private Limited',
        identifiers: { pan: 'AAACA1234B', cin: 'U74999MH2020PTC123456' },
      },
    });
    googleDriveService.downloadFile = async () => Readable.from([Buffer.from('%PDF-mock-content')]);

    // Case A: Missing GEMINI_API_KEY degrades gracefully & clears PENDING
    delete process.env.GEMINI_API_KEY;
    const missingKeyRes = await runChecklistItemPreCheck({
      firmId,
      caseId: 'DCK-2026-0001',
      checklistItemId: 'chk-pan',
      caseFileId: 'cf-1',
      driveFileId: 'drive-file-1',
      mimeType: 'application/pdf',
    });
    assert.strictEqual(missingKeyRes.skipped, true);
    assert.strictEqual(missingKeyRes.reason, 'missing_api_key');
    assert.strictEqual(persistedCase.checklist[0].aiVerification, null);

    // Case B: Valid Gemini response sets VERIFIED
    process.env.GEMINI_API_KEY = 'test-gemini-key-secret';
    global.fetch = async (_url, init) => {
      capturedGeminiBody = JSON.parse(init.body);
      return {
        ok: true,
        async json() {
          return {
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    status: 'VERIFIED',
                    detectedDocType: 'PAN Card',
                    entityMatch: true,
                    isSigned: null,
                    issues: [],
                  }),
                }],
              },
            }],
          };
        },
      };
    };

    const verifiedRes = await runChecklistItemPreCheck({
      firmId,
      caseId: 'DCK-2026-0001',
      checklistItemId: 'chk-pan',
      caseFileId: 'cf-1',
      driveFileId: 'drive-file-1',
      mimeType: 'application/pdf',
    });
    assert.strictEqual(verifiedRes.completed, true);
    assert.strictEqual(verifiedRes.status, 'VERIFIED');
    assert.strictEqual(persistedCase.checklist[0].aiVerification.status, 'VERIFIED');
    assert.strictEqual(persistedCase.checklist[0].aiVerification.entityMatch, true);
    assert.ok(persistedCase.checklist[0].aiVerification.checkedAt instanceof Date);
    assert.strictEqual(capturedGeminiBody.contents[0].parts[0].inline_data.mime_type, 'application/pdf');
    assert.ok(capturedGeminiBody.contents[0].parts[1].text.includes('AAACA1234B'));
    assert.ok(capturedGeminiBody.contents[0].parts[1].text.includes('U74999MH2020PTC123456'));

    // Case C: Disabled toggle skips Gemini
    firmEnabled = false;
    const disabledRes = await runChecklistItemPreCheck({
      firmId,
      caseId: 'DCK-2026-0001',
      checklistItemId: 'chk-pan',
      caseFileId: 'cf-1',
      driveFileId: 'drive-file-1',
      mimeType: 'application/pdf',
    });
    assert.strictEqual(disabledRes.skipped, true);
    assert.strictEqual(disabledRes.reason, 'disabled_by_firm_settings');
    assert.strictEqual(persistedCase.checklist[0].aiVerification, null);

    // Case D: Unreadable / Drive error degrades to UNREADABLE cleanly
    firmEnabled = true;
    googleDriveService.downloadFile = async () => {
      throw new Error('Corrupt stream');
    };
    const unreadableRes = await runChecklistItemPreCheck({
      firmId,
      caseId: 'DCK-2026-0001',
      checklistItemId: 'chk-pan',
      caseFileId: 'cf-1',
      driveFileId: 'drive-file-1',
      mimeType: 'application/pdf',
    });
    assert.strictEqual(unreadableRes.status, 'UNREADABLE');
    assert.strictEqual(persistedCase.checklist[0].aiVerification.status, 'UNREADABLE');
    assert.ok(persistedCase.checklist[0].aiVerification.issues.length > 0);

    console.log('✓ All aiDocumentPreCheck tests passed');
  } finally {
    Firm.findById = origFirmFindById;
    FirmStorage.findOne = origFirmStorageFindOne;
    Case.findOne = origCaseFindOne;
    Client.findOne = origClientFindOne;
    clientProfileStorageService.getClientProfile = origGetClientProfile;
    googleDriveService.downloadFile = origDownloadFile;
    global.fetch = origFetch;
    if (origGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGeminiKey;
  }
}

run().catch((err) => {
  console.error('aiDocumentPreCheck test failed:', err);
  process.exit(1);
});
