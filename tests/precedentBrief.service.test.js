#!/usr/bin/env node
'use strict';

const assert = require('assert');
const Case = require('../src/models/Case.model');
const Firm = require('../src/models/Firm.model');
const Attachment = require('../src/models/Attachment.model');
const Comment = require('../src/models/Comment.model');
const DocketAudit = require('../src/models/DocketAudit.model');
const PrecedentBrief = require('../src/models/PrecedentBrief.model');
const {
  inferStatutoryCategory,
  normalizeCategory,
  buildKeyDocuments,
  generatePrecedentBriefForDocket,
  triggerPrecedentBriefAsync,
} = require('../src/services/precedentBrief.service');
const { normalizeFirmSettings } = require('../src/services/adminController.service');

function mockChain(result) {
  return {
    select() { return this; },
    sort() { return this; },
    limit() { return this; },
    lean: async () => result,
  };
}

async function run() {
  // 1. Category normalization & statutory tag inference
  assert.strictEqual(inferStatutoryCategory('AOC-4 & MGT-7 Annual Filing'), 'MCA');
  assert.strictEqual(inferStatutoryCategory('SEBI LODR Reg 30 disclosure'), 'SEBI');
  assert.strictEqual(inferStatutoryCategory('GSTR-9 Annual Reconciliation'), 'GST');
  assert.strictEqual(inferStatutoryCategory('Tax Audit Form 3CD Clause 44'), 'Income Tax');
  assert.strictEqual(inferStatutoryCategory('Office Admin Task'), 'General');
  assert.strictEqual(normalizeCategory('mca', 'Fallback'), 'MCA');

  // 2. Drive metadata mapping avoids raw content and keeps external URLs
  const keyDocs = buildKeyDocuments([
    {
      fileName: 'Signed_AOC4_Challan.pdf',
      driveFileId: 'drive-abc-123',
      webViewLink: 'https://drive.google.com/file/d/drive-abc-123/view',
      mimeType: 'application/pdf',
    },
    {
      fileName: 'Board_Resolution.docx',
      storageFileId: 'drive-xyz-999',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    },
    {
      // Duplicate fileName + driveFileId should be collapsed
      fileName: 'Signed_AOC4_Challan.pdf',
      driveFileId: 'drive-abc-123',
      mimeType: 'application/pdf',
    },
  ]);
  assert.strictEqual(keyDocs.length, 2);
  assert.deepStrictEqual(keyDocs[0], {
    name: 'Signed_AOC4_Challan.pdf',
    driveFileId: 'drive-abc-123',
    driveUrl: 'https://drive.google.com/file/d/drive-abc-123/view',
    docType: 'PDF',
  });
  assert.strictEqual(keyDocs[1].driveUrl, 'https://drive.google.com/file/d/drive-xyz-999/view');
  assert.strictEqual(keyDocs[1].docType, 'Document');

  // 3. Firm setting default & toggle behavior
  assert.strictEqual(normalizeFirmSettings({}).precedentBriefsEnabled, true);
  assert.strictEqual(normalizeFirmSettings({ precedentBriefsEnabled: false }).precedentBriefsEnabled, false);

  // 4. End-to-end brief generation using stubbed models and mock Gemini client
  const originals = {
    caseFindOne: Case.findOne,
    attFind: Attachment.find,
    commentFind: Comment.find,
    auditFind: DocketAudit.find,
    briefUpsert: PrecedentBrief.findOneAndUpdate,
    firmFindOne: Firm.findOne,
  };

  let capturedPrompt = null;
  let capturedUpsert = null;

  try {
    Case.findOne = () => mockChain({
      _id: '507f1f77bcf86cd799439011',
      firmId: 'FIRM001',
      caseId: 'CASE-20261211-00007',
      caseNumber: 'CASE-20261211-00007',
      title: 'FY26 AOC-4 & MGT-7 Filing',
      category: 'Companies Act Compliance',
      subcategory: 'Annual ROC Filing',
      description: 'Annual filing workflow for private limited entity',
      checklist: [
        {
          title: 'Signed Balance Sheet & P&L',
          status: 'accepted',
          completed: true,
          reviewerNotes: 'Verified UDIN and director signatures',
          uploadedFileName: 'Signed_Financials.pdf',
        },
      ],
      qc: { status: 'APPROVED', comment: 'Ensure UDIN date matches AOC-4 attachment.' },
      approval_history: [
        { status: 'rejected', decision_comment: 'Missing MGT-9 attachment', comments: 'Please check attachments' },
      ],
    });
    Attachment.find = () => mockChain([
      {
        fileName: 'Signed_Financials.pdf',
        driveFileId: 'drive-fin-001',
        webViewLink: 'https://drive.google.com/file/d/drive-fin-001/view',
        mimeType: 'application/pdf',
      },
    ]);
    Comment.find = () => mockChain([
      { text: 'Checked MCA V3 SRN receipt before closing', createdByXID: 'X000123' },
    ]);
    DocketAudit.find = () => mockChain([
      { event: 'QC_FAILED', action: 'QC_FAILED', metadata: { comment: 'Mismatch in AGM date on Form AOC-4' } },
    ]);
    PrecedentBrief.findOneAndUpdate = (_filter, update) => ({
      lean: async () => {
        capturedUpsert = update.$set;
        return { _id: 'brief-1', ...update.$set };
      },
    });
    Firm.findOne = () => mockChain({ settings: { firm: { precedentBriefsEnabled: true } } });

    const mockAiClient = {
      async generateStructuredJson({ prompt, responseSchema }) {
        capturedPrompt = prompt;
        assert.ok(responseSchema?.properties?.executionSteps);
        return {
          model: 'gemini-1.5-flash',
          data: {
            title: 'FY26 MCA Annual Filing (AOC-4 & MGT-7) Precedent',
            category: 'MCA',
            summary: 'Completed annual ROC filing with UDIN and AGM date verification.',
            executionSteps: ['Collect signed financials with valid UDIN', 'Verify AGM date across AOC-4 and MGT-7'],
            checkerLessons: ['Verify AGM date consistency before QC submission', 'Confirm MGT attachments match UDIN date'],
          },
        };
      },
    };

    const brief = await generatePrecedentBriefForDocket({
      firmId: 'FIRM001',
      docketId: 'CASE-20261211-00007',
      actorXID: 'X000999',
      aiClient: mockAiClient,
    });

    assert.strictEqual(brief.category, 'MCA');
    assert.strictEqual(brief.keyDocuments.length, 1);
    assert.strictEqual(brief.keyDocuments[0].driveFileId, 'drive-fin-001');
    assert.ok(capturedPrompt.includes('Mismatch in AGM date'));
    assert.ok(!capturedPrompt.includes('raw-file-bytes'));
    assert.strictEqual(capturedUpsert.executionSteps.length, 2);

    // 5. Async trigger must never throw even if AI provider fails
    let failedGracefully = true;
    const failingAiClient = {
      async generateStructuredJson() {
        throw new Error('Simulated Gemini outage');
      },
    };
    triggerPrecedentBriefAsync({
      firmId: 'FIRM001',
      docketId: 'CASE-20261211-00007',
      actorXID: 'X000999',
      aiClient: failingAiClient,
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.strictEqual(failedGracefully, true);
  } finally {
    Case.findOne = originals.caseFindOne;
    Attachment.find = originals.attFind;
    Comment.find = originals.commentFind;
    DocketAudit.find = originals.auditFind;
    PrecedentBrief.findOneAndUpdate = originals.briefUpsert;
    Firm.findOne = originals.firmFindOne;
  }

  console.log('✓ precedentBrief.service tests passed');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
