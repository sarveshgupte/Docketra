'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');

const Firm = require('../src/models/Firm.model');
const PrecedentDocument = require('../src/models/PrecedentDocument.model');
const geminiFileSearch = require('../src/services/ai/geminiFileSearch.service');
const precedentSearchService = require('../src/services/precedentSearch.service');
const precedentController = require('../src/controllers/precedent.controller');

async function test(name, fn) {
  try {
    await fn();
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}:`, error);
    throw error;
  }
}

async function run() {
  console.log('Running precedentSearch.test.js...');

  await test('Firm and PrecedentDocument schemas include required File Search & sync fields', () => {
    assert.ok(Firm.schema.path('aiConfig.geminiFileSearchStoreId'));
    assert.ok(Firm.schema.path('aiConfig.drivePrecedentFolderId'));
    assert.ok(Firm.schema.path('aiConfig.precedentSearchEnabled'));

    assert.ok(PrecedentDocument.schema.path('firmId'));
    assert.ok(PrecedentDocument.schema.path('driveFileId'));
    assert.ok(PrecedentDocument.schema.path('driveWebViewLink'));
    assert.ok(PrecedentDocument.schema.path('geminiDocumentName'));
    assert.ok(PrecedentDocument.schema.path('statutoryDomain'));
    assert.ok(PrecedentDocument.schema.path('docType'));
    assert.ok(PrecedentDocument.schema.path('fiscalYear'));
    assert.deepStrictEqual(
      PrecedentDocument.PRECEDENT_SYNC_STATUSES,
      ['PENDING', 'INDEXING', 'INDEXED', 'FAILED']
    );
  });

  await test('ensureFirmFileSearchStore lazily creates store once using models/gemini-embedding-2', async () => {
    const origFindById = Firm.findById;
    const origFindOneAndUpdate = Firm.findOneAndUpdate;
    const origEnvKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-gemini-key';

    let createdBodies = [];
    const fetchStub = async (url, opts) => {
      if (url.endsWith('/fileSearchStores')) {
        createdBodies.push(JSON.parse(opts.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({ name: 'fileSearchStores/firm-abc-store' }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    try {
      let savedStoreId = null;
      Firm.findById = () => ({
        select: () => ({
          lean: async () => ({
            _id: '507f1f77bcf86cd799439011',
            firmId: 'FIRM001',
            aiConfig: { geminiFileSearchStoreId: savedStoreId },
          }),
        }),
      });
      Firm.findOneAndUpdate = (_query, update) => {
        savedStoreId = update.$set['aiConfig.geminiFileSearchStoreId'];
        return {
          select: () => ({
            lean: async () => ({ aiConfig: { geminiFileSearchStoreId: savedStoreId } }),
          }),
        };
      };

      const first = await geminiFileSearch.ensureFirmFileSearchStore('507f1f77bcf86cd799439011', {
        fetchImpl: fetchStub,
      });
      assert.strictEqual(first, 'fileSearchStores/firm-abc-store');
      assert.strictEqual(createdBodies.length, 1);
      assert.strictEqual(createdBodies[0].embeddingModel, 'models/gemini-embedding-2');

      const second = await geminiFileSearch.ensureFirmFileSearchStore('507f1f77bcf86cd799439011', {
        fetchImpl: fetchStub,
      });
      assert.strictEqual(second, 'fileSearchStores/firm-abc-store');
      assert.strictEqual(createdBodies.length, 1, 'Existing store ID must prevent duplicate store creation');
    } finally {
      Firm.findById = origFindById;
      Firm.findOneAndUpdate = origFindOneAndUpdate;
      process.env.GEMINI_API_KEY = origEnvKey;
    }
  });

  await test('uploadFileToFileSearchStore uploads via resumable session, passes metadata, and polls until done', async () => {
    const origEnvKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-gemini-key';

    let pollCount = 0;
    let startBody = null;
    const fetchStub = async (url, opts) => {
      if (url.includes(':uploadToFileSearchStore')) {
        startBody = JSON.parse(opts.body);
        return {
          ok: true,
          status: 200,
          headers: { get: (h) => (h.toLowerCase() === 'x-goog-upload-url' ? 'https://upload.example/session-1' : null) },
        };
      }
      if (url === 'https://upload.example/session-1') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ name: 'fileSearchStores/s1/operations/op1', done: false }),
        };
      }
      if (url.endsWith('/fileSearchStores/s1/operations/op1')) {
        pollCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => (
            pollCount < 2
              ? { name: 'fileSearchStores/s1/operations/op1', done: false }
              : {
                  name: 'fileSearchStores/s1/operations/op1',
                  done: true,
                  response: { documentName: 'fileSearchStores/s1/documents/doc-99' },
                }
          ),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    try {
      const result = await geminiFileSearch.uploadFileToFileSearchStore({
        firm: { aiConfig: {} },
        storeId: 'fileSearchStores/s1',
        buffer: Buffer.from('Section 148A precedent text'),
        displayName: '148A Precedent.pdf',
        mimeType: 'application/pdf',
        customMetadata: {
          statutory_domain: 'Income Tax',
          doc_type: 'Notice Reply',
          drive_file_id: 'drive-file-42',
        },
        fetchImpl: fetchStub,
        pollIntervalMs: 0,
      });

      assert.strictEqual(result.geminiDocumentName, 'fileSearchStores/s1/documents/doc-99');
      assert.strictEqual(pollCount, 2);
      assert.ok(startBody.customMetadata.some((m) => m.key === 'drive_file_id' && m.stringValue === 'drive-file-42'));
      assert.ok(startBody.customMetadata.some((m) => m.key === 'statutory_domain' && m.stringValue === 'Income Tax'));
    } finally {
      process.env.GEMINI_API_KEY = origEnvKey;
    }
  });

  await test('askFileSearchStore scopes query strictly to firm store with metadataFilter', async () => {
    const origEnvKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-gemini-key';

    let capturedUrl = '';
    let capturedBody = null;
    const fetchStub = async (url, opts) => {
      capturedUrl = url;
      capturedBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: { parts: [{ text: 'Precedent states reassessment notice must show tangible material.' }] },
              groundingMetadata: {
                groundingChunks: [
                  {
                    retrievedContext: {
                      title: 'Sec 148A Reply Brief',
                      text: 'Tangible material requirement...',
                      documentName: 'fileSearchStores/firm-1/documents/doc-1',
                    },
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    try {
      const filter = geminiFileSearch.buildMetadataFilterExpression({
        statutoryDomain: 'Income Tax',
        docType: 'Notice Reply',
      });
      const res = await geminiFileSearch.askFileSearchStore({
        firm: { aiConfig: { geminiFileSearchStoreId: 'fileSearchStores/firm-1' } },
        query: 'Section 148A defence',
        metadataFilter: filter,
        fetchImpl: fetchStub,
      });

      assert.ok(capturedUrl.includes('gemini-4-hydrogen:generateContent'));
      assert.deepStrictEqual(capturedBody.tools[0].fileSearch.fileSearchStoreNames, ['fileSearchStores/firm-1']);
      assert.strictEqual(capturedBody.tools[0].fileSearch.metadataFilter, 'statutory_domain = "Income Tax" AND doc_type = "Notice Reply"');
      assert.strictEqual(res.chunks.length, 1);
    } finally {
      process.env.GEMINI_API_KEY = origEnvKey;
    }
  });

  await test('processPrecedentIndexJob removes stale Gemini document, uploads new version, and cleans temp file on failure/success', async () => {
    const tmpBefore = new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('precedent-')));
    let deletedDocName = null;
    let statusUpdates = [];

    const mockPrecedentModel = {
      findOne: async () => ({
        _id: 'doc-id-1',
        firmId: 'firm-obj-1',
        driveFileId: 'drive-123',
        title: 'SEBI LODR Brief',
        mimeType: 'application/pdf',
        statutoryDomain: 'SEBI',
        docType: 'Precedent',
        fiscalYear: 'FY 2025-26',
        geminiDocumentName: 'fileSearchStores/firm-1/documents/old-stale',
      }),
      updateOne: async (_q, update) => {
        statusUpdates.push(update.$set.syncStatus);
      },
      findOneAndUpdate: async (_q, update) => ({
        _id: 'doc-id-1',
        ...update.$set,
      }),
    };

    const mockFirmModel = {
      findById: () => ({
        select: () => ({
          lean: async () => ({ _id: 'firm-obj-1', firmId: 'FIRM01', aiConfig: { geminiFileSearchStoreId: 'fileSearchStores/firm-1' } }),
        }),
      }),
    };

    const mockDrive = {
      getFileMetadata: async () => ({
        id: 'drive-123',
        name: 'SEBI LODR Brief.pdf',
        mimeType: 'application/pdf',
        webViewLink: 'https://drive.google.com/file/d/drive-123/view',
        modifiedTime: '2026-10-01T10:00:00.000Z',
      }),
      downloadFile: async () => Readable.from([Buffer.from('Updated precedent content')]),
    };

    let uploadedTempPath = null;
    const mockGemini = {
      ensureFirmFileSearchStore: async () => 'fileSearchStores/firm-1',
      deleteDocumentFromFileSearchStore: async ({ geminiDocumentName }) => {
        deletedDocName = geminiDocumentName;
        return { deleted: true };
      },
      uploadFileToFileSearchStore: async ({ filePath }) => {
        uploadedTempPath = filePath;
        assert.ok(fs.existsSync(filePath), 'Temp file should exist during upload');
        return { geminiDocumentName: 'fileSearchStores/firm-1/documents/new-v2' };
      },
    };

    const result = await precedentSearchService.processPrecedentIndexJob(
      { firmId: 'firm-obj-1', precedentDocumentId: 'doc-id-1' },
      {
        PrecedentDocument: mockPrecedentModel,
        Firm: mockFirmModel,
        driveService: mockDrive,
        geminiFileSearch: mockGemini,
      }
    );

    assert.strictEqual(deletedDocName, 'fileSearchStores/firm-1/documents/old-stale');
    assert.strictEqual(result.geminiDocumentName, 'fileSearchStores/firm-1/documents/new-v2');
    assert.ok(statusUpdates.includes('INDEXING'));
    assert.strictEqual(fs.existsSync(uploadedTempPath), false, 'Temp file must be deleted after indexing');

    const tmpAfter = new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('precedent-')));
    assert.strictEqual(tmpAfter.size, tmpBefore.size, 'No orphaned precedent temp files left in os.tmpdir()');
  });

  await test('askPrecedents attaches driveWebViewLink citations and returns explicit fallback when ungrounded', async () => {
    const mockFirmModel = {
      findById: () => ({
        select: () => ({
          lean: async () => ({
            _id: 'firm-obj-1',
            aiConfig: { geminiFileSearchStoreId: 'fileSearchStores/firm-1' },
          }),
        }),
      }),
    };

    const mockPrecedentModel = {
      find: () => ({
        select: () => ({
          lean: async () => [
            {
              _id: 'doc-1',
              title: 'Board Resolution Waiver Template',
              driveFileId: 'drive-file-77',
              driveWebViewLink: 'https://drive.google.com/file/d/drive-file-77/view',
              statutoryDomain: 'Companies Act',
              docType: 'Board Resolution',
              fiscalYear: 'FY 2024-25',
              geminiDocumentName: 'fileSearchStores/firm-1/documents/doc-77',
            },
          ],
        }),
      }),
    };

    const groundedRes = await precedentSearchService.askPrecedents(
      'firm-obj-1',
      { query: 'How did we draft MGT-7 waiver board resolution?', statutoryDomain: 'Companies Act' },
      {
        Firm: mockFirmModel,
        PrecedentDocument: mockPrecedentModel,
        geminiFileSearch: {
          ...geminiFileSearch,
          askFileSearchStore: async () => ({
            answer: 'Cite Board Resolution Waiver Template regarding Section 92 filing.',
            chunks: [
              {
                documentName: 'fileSearchStores/firm-1/documents/doc-77',
                text: 'Resolved that late filing condonation...',
              },
            ],
            model: 'gemini-4-hydrogen',
          }),
        },
      }
    );

    assert.strictEqual(groundedRes.grounded, true);
    assert.strictEqual(groundedRes.citations.length, 1);
    assert.strictEqual(groundedRes.citations[0].driveWebViewLink, 'https://drive.google.com/file/d/drive-file-77/view');

    const ungroundedRes = await precedentSearchService.askPrecedents(
      'firm-obj-1',
      { query: 'Unmatched obscure maritime tariff question' },
      {
        Firm: mockFirmModel,
        PrecedentDocument: mockPrecedentModel,
        geminiFileSearch: {
          ...geminiFileSearch,
          askFileSearchStore: async () => ({
            answer: 'General speculation without source.',
            chunks: [],
            model: 'gemini-4-hydrogen',
          }),
        },
      }
    );

    assert.strictEqual(ungroundedRes.grounded, false);
    assert.strictEqual(ungroundedRes.citations.length, 0);
    assert.strictEqual(ungroundedRes.answer, precedentSearchService.NO_MATCHING_PRECEDENT_MESSAGE);
  });

  await test('precedentController enforces strict tenant firmId matching', async () => {
    const reqMismatch = {
      params: { firmId: 'OTHER_FIRM_ID' },
      ownershipFirmId: '507f1f77bcf86cd799439011',
      firmId: 'DEFAULT_TENANT_1',
      firm: { _id: '507f1f77bcf86cd799439011', firmId: 'FIRM001', firmSlug: 'firm-one' },
    };
    assert.strictEqual(precedentController.isTenantFirmMatch(reqMismatch), false);

    let statusCode = null;
    let bodyPayload = null;
    await precedentController.ask(reqMismatch, {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        bodyPayload = payload;
        return this;
      },
    });
    assert.strictEqual(statusCode, 403);
    assert.strictEqual(bodyPayload.code, 'TENANT_SCOPE_MISMATCH');

    assert.strictEqual(
      precedentController.isTenantFirmMatch({ ...reqMismatch, params: { firmId: 'firm-one' } }),
      true
    );
  });

  await test('precedentIndex.queue and worker behave cleanly without REDIS_URL', async () => {
    delete process.env.REDIS_URL;
    const queuePath = path.resolve(__dirname, '../src/queues/precedentIndex.queue.js');
    const workerPath = path.resolve(__dirname, '../src/workers/precedentIndex.worker.js');
    delete require.cache[queuePath];
    delete require.cache[workerPath];

    const { precedentIndexQueue, enqueuePrecedentIndexJob } = require('../src/queues/precedentIndex.queue');
    assert.strictEqual(precedentIndexQueue, null);

    const enqueueRes = await enqueuePrecedentIndexJob({ firmId: 'f1', precedentDocumentId: 'd1' });
    assert.strictEqual(enqueueRes.queued, false);
    assert.strictEqual(enqueueRes.error.message, 'REDIS_UNAVAILABLE');

    require('../src/workers/precedentIndex.worker');
    const { getWorkerStatuses } = require('../src/services/workerRegistry.service');
    assert.strictEqual(getWorkerStatuses().precedentIndex.status, 'disabled');
  });

  console.log('All precedentSearch.test.js assertions passed!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
