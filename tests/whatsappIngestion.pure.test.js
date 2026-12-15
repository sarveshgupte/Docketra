const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const { cleanupTempFile } = require('../src/utils/tempFile');
const {
  normalizePhoneNumber,
  verifyWebhookHandshake,
  verifySignature,
  extractIncomingMedia,
  buildConfirmationMessage,
  downloadWhatsAppMedia,
  processIncomingMediaItem,
} = require('../src/services/whatsappIngestion.service');

test('WhatsApp Ingestion - Phone Number Normalization', () => {
  // Standard 10-digit Indian mobile
  const r1 = normalizePhoneNumber('9820012345');
  assert.strictEqual(r1.full, '919820012345');
  assert.strictEqual(r1.local, '9820012345');

  // With spaces and hyphens
  const r2 = normalizePhoneNumber('+91 98200-12345');
  assert.strictEqual(r2.full, '919820012345');
  assert.strictEqual(r2.local, '9820012345');

  // 11-digit with leading 0
  const r3 = normalizePhoneNumber('09820012345');
  assert.strictEqual(r3.full, '919820012345');
  assert.strictEqual(r3.local, '9820012345');

  // Already 12-digit with 91
  const r4 = normalizePhoneNumber('919820012345');
  assert.strictEqual(r4.full, '919820012345');
  assert.strictEqual(r4.local, '9820012345');

  // Empty or invalid input
  const r5 = normalizePhoneNumber('');
  assert.strictEqual(r5.full, '');
  assert.strictEqual(r5.local, '');
});

test('WhatsApp Ingestion - Verification Handshake (GET)', () => {
  const expectedToken = 'test_webhook_secret_123';

  // Valid subscribe handshake
  const validResult = verifyWebhookHandshake({
    mode: 'subscribe',
    token: 'test_webhook_secret_123',
    challenge: 'challenge_code_999',
    expectedToken,
  });
  assert.strictEqual(validResult.valid, true);
  assert.strictEqual(validResult.challenge, 'challenge_code_999');

  // Invalid token
  const invalidTokenResult = verifyWebhookHandshake({
    mode: 'subscribe',
    token: 'wrong_secret',
    challenge: 'challenge_code_999',
    expectedToken,
  });
  assert.strictEqual(invalidTokenResult.valid, false);
  assert.strictEqual(invalidTokenResult.challenge, null);

  // Wrong mode
  const wrongModeResult = verifyWebhookHandshake({
    mode: 'unsubscribe',
    token: 'test_webhook_secret_123',
    challenge: 'challenge_code_999',
    expectedToken,
  });
  assert.strictEqual(wrongModeResult.valid, false);
});

test('WhatsApp Ingestion - HMAC-SHA256 Signature Verification (POST)', () => {
  const appSecret = 'meta_app_secret_test_key_456';
  const rawBody = JSON.stringify({ object: 'whatsapp_business_account', test: true });

  // Generate valid signature
  const validHmac = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const validHeader = `sha256=${validHmac}`;

  assert.strictEqual(
    verifySignature({ rawBody, signatureHeader: validHeader, appSecret }),
    true
  );

  // Tampered payload
  const tamperedBody = JSON.stringify({ object: 'whatsapp_business_account', test: false });
  assert.strictEqual(
    verifySignature({ rawBody: tamperedBody, signatureHeader: validHeader, appSecret }),
    false
  );

  // Missing or malformed header
  assert.strictEqual(
    verifySignature({ rawBody, signatureHeader: 'invalid_format', appSecret }),
    false
  );
  assert.strictEqual(
    verifySignature({ rawBody, signatureHeader: '', appSecret }),
    false
  );

  // Fail-closed when appSecret is missing
  assert.strictEqual(
    verifySignature({ rawBody, signatureHeader: validHeader, appSecret: '' }),
    false
  );
});

test('WhatsApp Ingestion - Extract Incoming Media Items from Meta Webhook Payload', () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_12345',
        changes: [
          {
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550234567',
                phone_number_id: 'PNID_888',
              },
              contacts: [
                {
                  profile: { name: 'Ramesh Sharma' },
                  wa_id: '919820012345',
                },
              ],
              messages: [
                {
                  from: '919820012345',
                  id: 'wamid.HBgLMOTE5ODIwMDEyMzQ1',
                  timestamp: '1715421000',
                  type: 'document',
                  document: {
                    filename: 'HDFC_Bank_Statement.pdf',
                    mime_type: 'application/pdf',
                    sha256: 'hash123',
                    id: 'MEDIA_ID_DOC_1',
                  },
                },
                {
                  from: '919820012345',
                  id: 'wamid.HBgLMOTE5ODIwMDEyMzQ2',
                  timestamp: '1715421050',
                  type: 'image',
                  image: {
                    caption: 'Challan for GST May',
                    mime_type: 'image/jpeg',
                    sha256: 'hash456',
                    id: 'MEDIA_ID_IMG_2',
                  },
                },
              ],
            },
            field: 'messages',
          },
        ],
      },
    ],
  };

  const items = extractIncomingMedia(payload);
  assert.strictEqual(items.length, 2);

  // Item 1: Document
  assert.strictEqual(items[0].type, 'document');
  assert.strictEqual(items[0].senderPhone, '919820012345');
  assert.strictEqual(items[0].contactName, 'Ramesh Sharma');
  assert.strictEqual(items[0].mediaData.filename, 'HDFC_Bank_Statement.pdf');
  assert.strictEqual(items[0].mediaData.mimeType, 'application/pdf');
  assert.strictEqual(items[0].mediaData.id, 'MEDIA_ID_DOC_1');
  assert.strictEqual(items[0].businessPhoneNumberId, 'PNID_888');

  // Item 2: Image
  assert.strictEqual(items[1].type, 'image');
  assert.strictEqual(items[1].caption, 'Challan for GST May');
  assert.strictEqual(items[1].mediaData.mimeType, 'image/jpeg');
  assert.strictEqual(items[1].mediaData.id, 'MEDIA_ID_IMG_2');
});

test('WhatsApp Ingestion - Confirmation Message Builder', () => {
  const msg = buildConfirmationMessage({
    clientName: 'Ramesh Sharma',
    docketTitle: 'GST Audit FY 2024-25',
    fileName: 'HDFC_Bank_Statement.pdf',
    firmName: 'Sharma & Associates',
  });

  assert.ok(msg.includes('Namaste Ramesh Sharma,'));
  assert.ok(msg.includes('*HDFC_Bank_Statement.pdf*'));
  assert.ok(msg.includes('*GST Audit FY 2024-25*'));
  assert.ok(msg.includes("firm's Google Drive archive"));
  assert.ok(msg.includes('*Sharma & Associates*'));
});

test('WhatsApp Ingestion - downloadWhatsAppMedia fetches binary to temp file with size and checksum', async () => {
  const sampleBytes = Buffer.from('%PDF-1.4 fake bank statement bytes');
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    if (url.includes('graph.facebook.com/v19.0/MEDIA_99')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=MEDIA_99',
          mime_type: 'application/pdf',
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => sampleBytes.buffer.slice(
        sampleBytes.byteOffset,
        sampleBytes.byteOffset + sampleBytes.byteLength
      ),
    };
  };

  let downloaded;
  try {
    downloaded = await downloadWhatsAppMedia({
      mediaId: 'MEDIA_99',
      filename: '../../Bank Statement?.pdf',
      mimeType: 'application/pdf',
      firmId: '507f1f77bcf86cd799439011',
      accessToken: 'wa_token_test',
      fetchImpl: mockFetch,
    });

    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].headers.Authorization, 'Bearer wa_token_test');
    assert.strictEqual(downloaded.size, sampleBytes.length);
    assert.strictEqual(downloaded.mimeType, 'application/pdf');
    assert.strictEqual(downloaded.originalName, 'Bank Statement_.pdf');
    assert.strictEqual(
      downloaded.checksum,
      crypto.createHash('sha256').update(sampleBytes).digest('hex')
    );
    const written = await fs.readFile(downloaded.localPath);
    assert.deepStrictEqual(written, sampleBytes);
    assert.ok(downloaded.localPath.includes(`${path.sep}uploads${path.sep}tmp${path.sep}`));
  } finally {
    if (downloaded?.localPath) {
      await cleanupTempFile(downloaded.localPath);
    }
  }
});

test('WhatsApp Ingestion - processIncomingMediaItem downloads media, queues storage, and deduplicates retries', async () => {
  const existingDocs = [];
  const createdCaseFiles = [];
  const comments = [];
  const queuedJobs = [];
  const outboundMessages = [];
  let downloadCount = 0;

  const sampleBytes = Buffer.from('binary-challan-payload');
  const tmpTestDir = path.resolve(__dirname, '../uploads/tmp/test_firm_wa');
  await fs.mkdir(tmpTestDir, { recursive: true });

  const mockCaseFileModel = {
    findOne: (query) => ({
      select: () => ({
        lean: async () => {
          const clauses = query.$or || [];
          return existingDocs.find((doc) =>
            clauses.some(
              (c) =>
                (c.externalMessageId && doc.externalMessageId === c.externalMessageId) ||
                (c.whatsAppMediaId && doc.whatsAppMediaId === c.whatsAppMediaId)
            )
          ) || null;
        },
      }),
    }),
    create: async (payload) => {
      const duplicate = existingDocs.find(
        (doc) => doc.externalMessageId && doc.externalMessageId === payload.externalMessageId
      );
      if (duplicate) {
        const err = new Error('E11000 duplicate key error');
        err.code = 11000;
        throw err;
      }
      const doc = { _id: `cf_${existingDocs.length + 1}`, ...payload };
      existingDocs.push(doc);
      createdCaseFiles.push(doc);
      return doc;
    },
  };

  const mockDownload = async ({ filename }) => {
    downloadCount += 1;
    const localPath = path.join(tmpTestDir, `test-${downloadCount}-${filename}`);
    await fs.writeFile(localPath, sampleBytes);
    return {
      localPath,
      originalName: filename,
      mimeType: 'application/pdf',
      size: sampleBytes.length,
      checksum: 'abc123',
    };
  };

  const baseDeps = {
    resolveClientAndDocket: async () => ({
      client: { clientId: 'C0001', firmId: 'test_firm_wa', name: 'Ramesh' },
      targetCase: {
        _id: 'case_obj_1',
        caseId: 'CASE-101',
        caseNumber: '101',
        title: 'GST Filing',
        firmId: 'test_firm_wa',
        drive: {
          firmRootFolderId: 'f1',
          cfsRootFolderId: 'c1',
          attachmentsFolderId: 'att_folder_1',
          documentsFolderId: 'd1',
          evidenceFolderId: 'e1',
          internalFolderId: 'i1',
        },
      },
    }),
    downloadWhatsAppMedia: mockDownload,
    CaseFile: mockCaseFileModel,
    Comment: { create: async (c) => comments.push(c) },
    Case: { updateOne: async () => ({ acknowledged: true }) },
    cfsDriveService: {
      validateCFSMetadata: async () => true,
      getFolderIdForFileType: (drive) => drive.attachmentsFolderId,
    },
    StorageProviderFactoryModule: { StorageProviderFactory: {} },
    storageQueue: {
      JOB_TYPES: { UPLOAD_FILE: 'UPLOAD_FILE' },
      enqueueStorageJob: async (type, payload) => {
        queuedJobs.push({ type, payload });
        return { id: 'job_1' };
      },
    },
    sendWhatsAppMessage: async (msg) => {
      outboundMessages.push(msg);
      return { success: true };
    },
  };

  const item = {
    msgId: 'wamid.dedup.1',
    senderPhone: '919820012345',
    contactName: 'Ramesh',
    businessPhoneNumberId: 'PNID_1',
    mediaData: {
      id: 'MEDIA_DEDUP_1',
      filename: 'GSTR3B.pdf',
      mimeType: 'application/pdf',
    },
    caption: 'GSTR3B',
  };

  try {
    const first = await processIncomingMediaItem(item, baseDeps);
    assert.strictEqual(first.success, true);
    assert.strictEqual(first.status, 'AUTO_FILED');
    assert.strictEqual(first.fileSize, sampleBytes.length);
    assert.strictEqual(first.queuedUpload, true);
    assert.strictEqual(createdCaseFiles.length, 1);
    assert.strictEqual(createdCaseFiles[0].source, 'whatsapp_intake');
    assert.strictEqual(createdCaseFiles[0].uploadStatus, 'pending');
    assert.strictEqual(createdCaseFiles[0].size, sampleBytes.length);
    assert.strictEqual(createdCaseFiles[0].externalMessageId, 'wamid.dedup.1');
    assert.strictEqual(queuedJobs.length, 1);
    assert.strictEqual(queuedJobs[0].type, 'UPLOAD_FILE');
    assert.strictEqual(queuedJobs[0].payload.folderId, 'att_folder_1');
    assert.strictEqual(comments.length, 1);
    assert.strictEqual(outboundMessages.length, 1);

    // Retry delivery of the same webhook message ID must be ignored cleanly
    const retry = await processIncomingMediaItem(item, baseDeps);
    assert.strictEqual(retry.success, true);
    assert.strictEqual(retry.status, 'DUPLICATE_SKIPPED');
    assert.strictEqual(downloadCount, 1);
    assert.strictEqual(createdCaseFiles.length, 1);
    assert.strictEqual(comments.length, 1);
    assert.strictEqual(outboundMessages.length, 1);

    // Failed download must not persist stub CaseFile or send false confirmation
    const failedDownload = await processIncomingMediaItem(
      { ...item, msgId: 'wamid.fail.2', mediaData: { ...item.mediaData, id: 'MEDIA_FAIL_2' } },
      {
        ...baseDeps,
        downloadWhatsAppMedia: async () => {
          throw new Error('Meta API 502');
        },
      }
    );
    assert.strictEqual(failedDownload.success, false);
    assert.strictEqual(failedDownload.status, 'MEDIA_DOWNLOAD_FAILED');
    assert.strictEqual(createdCaseFiles.length, 1);
    assert.strictEqual(outboundMessages.length, 1);
  } finally {
    for (const cf of createdCaseFiles) {
      await cleanupTempFile(cf.localPath);
    }
    await fs.rm(tmpTestDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('WhatsApp Webhook - handleWebhook responds 200 immediately without waiting for media processing', async () => {
  const controllerPath = require.resolve('../src/controllers/whatsappWebhook.controller');
  const servicePath = require.resolve('../src/services/whatsappIngestion.service');
  const origController = require.cache[controllerPath];
  const origService = require.cache[servicePath];
  const origSecret = process.env.WHATSAPP_APP_SECRET;

  const processedIds = [];
  let responseSentAt = null;
  let processingCompletedAt = null;

  try {
    process.env.WHATSAPP_APP_SECRET = 'test_secret_webhook';
    delete require.cache[controllerPath];
    require.cache[servicePath] = {
      id: servicePath,
      filename: servicePath,
      loaded: true,
      exports: {
        verifyWebhookHandshake,
        verifySignature,
        extractIncomingMedia,
        processIncomingMediaItem: async (item) => {
          await new Promise((resolve) => setTimeout(resolve, 40));
          processedIds.push(item.msgId);
          processingCompletedAt = Date.now();
          return { success: true };
        },
      },
    };

    const { handleWebhook } = require('../src/controllers/whatsappWebhook.controller');
    const body = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: 'PN1' },
                messages: [
                  {
                    from: '919820012345',
                    id: 'wamid.async.1',
                    type: 'document',
                    document: { id: 'MEDIA_ASYNC_1', filename: 'a.pdf', mime_type: 'application/pdf' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const rawBody = JSON.stringify(body);
    const sig = `sha256=${crypto.createHmac('sha256', 'test_secret_webhook').update(rawBody).digest('hex')}`;

    const out = {};
    const res = {
      status(code) {
        out.statusCode = code;
        return this;
      },
      json(payload) {
        out.body = payload;
        responseSentAt = Date.now();
        return this;
      },
    };

    await handleWebhook({ headers: { 'x-hub-signature-256': sig }, rawBody, body }, res);

    assert.strictEqual(out.statusCode, 200);
    assert.strictEqual(out.body.success, true);
    assert.strictEqual(out.body.accepted, 1);
    assert.strictEqual(out.body.queued, true);
    assert.strictEqual(processedIds.length, 0);

    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepStrictEqual(processedIds, ['wamid.async.1']);
    assert.ok(processingCompletedAt >= responseSentAt);
  } finally {
    if (origSecret === undefined) {
      delete process.env.WHATSAPP_APP_SECRET;
    } else {
      process.env.WHATSAPP_APP_SECRET = origSecret;
    }
    if (origController) require.cache[controllerPath] = origController;
    else delete require.cache[controllerPath];
    if (origService) require.cache[servicePath] = origService;
    else delete require.cache[servicePath];
  }
});
