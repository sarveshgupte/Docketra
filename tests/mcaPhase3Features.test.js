#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const {
  generateCharges,
  lookupCompany,
  testGatewayConnection,
} = require('../src/services/mca.service');
const { normalizeFirmSettings, DEFAULT_FIRM_SETTINGS } = require('../src/services/adminController.service');
const clientSchemas = require('../src/schemas/client.routes.schema');
const adminSchemas = require('../src/schemas/admin.routes.schema');

(async () => {
  console.log('Running MCA Phase 3 Features tests...');

  // 1. Test Index of Charges generation
  const charges = generateCharges('368291', 2021);
  assert.ok(Array.isArray(charges), 'generateCharges must return an array');
  assert.ok(charges.length >= 2, 'Should generate at least 2 bank charges');

  const openCharge = charges.find((c) => c.status === 'Open');
  assert.ok(openCharge, 'Should have an active open charge');
  assert.ok(openCharge.chargeId.startsWith('CHG-'), 'Charge ID should have CHG- prefix');
  assert.ok(openCharge.chargeHolder.includes('Bank'), 'Charge holder should be an institutional lender');
  assert.ok(openCharge.amount >= 1000000, 'Charge amount should reflect corporate lending scale');
  assert.ok(openCharge.assetHypothecated.length > 10, 'Asset hypothecated should describe security');
  assert.strictEqual(openCharge.dateOfSatisfaction, null, 'Open charge should have null dateOfSatisfaction');

  const satisfiedCharge = charges.find((c) => c.status === 'Satisfied');
  assert.ok(satisfiedCharge, 'Should have a satisfied historical charge');
  assert.ok(satisfiedCharge.dateOfSatisfaction instanceof Date, 'Satisfied charge should have dateOfSatisfaction');

  // 2. Deterministic lookupCompany includes charges
  const company = await lookupCompany({ cin: 'U72900MH2021PTC368291' });
  assert.ok(Array.isArray(company.charges), 'Dossier must contain charges array');
  assert.strictEqual(company.charges.length, charges.length, 'Charges length should match');

  // 3. Firm MCA Gateway Settings normalization
  const defaultNormalized = normalizeFirmSettings({});
  assert.deepStrictEqual(defaultNormalized.mcaGateway, DEFAULT_FIRM_SETTINGS.mcaGateway);
  assert.strictEqual(defaultNormalized.mcaGateway.provider, 'sandbox');
  assert.strictEqual(defaultNormalized.mcaGateway.cacheTtlDays, 30);

  const customNormalized = normalizeFirmSettings({
    mcaGateway: {
      provider: 'surepass',
      apiKey: 'test-api-key-999',
      apiUrl: 'https://kyc.surepass.io/api/v1/corporate/mca',
      cacheTtlDays: 60,
    },
  });
  assert.strictEqual(customNormalized.mcaGateway.provider, 'surepass');
  assert.strictEqual(customNormalized.mcaGateway.apiKey, 'test-api-key-999');
  assert.strictEqual(customNormalized.mcaGateway.apiUrl, 'https://kyc.surepass.io/api/v1/corporate/mca');
  assert.strictEqual(customNormalized.mcaGateway.cacheTtlDays, 60);

  // 4. Test Gateway Connection tester
  const sandboxTest = await testGatewayConnection({ provider: 'sandbox' });
  assert.strictEqual(sandboxTest.success, true);
  assert.strictEqual(sandboxTest.provider, 'sandbox');

  await assert.rejects(
    async () => {
      await testGatewayConnection({ provider: 'karza', apiKey: '' });
    },
    /API Key is required/
  );

  // 5. Schema validation for POST /:clientId/mca/send-alarm
  const alarmSchema = clientSchemas['POST /:clientId/mca/send-alarm'];
  assert.ok(alarmSchema, 'client.routes.schema must define schema for POST /:clientId/mca/send-alarm');

  // Valid alarm payload
  const validAlarm = alarmSchema.body.safeParse({
    formName: 'DIR-3 KYC',
    channels: ['email', 'whatsapp'],
    recipientEmail: 'compliance@example.com',
    recipientPhone: '9820012345',
    targetDirectors: ['Aditya Sharma (DIN 01234567)'],
  });
  assert.strictEqual(validAlarm.success, true, 'Valid alarm payload should parse successfully');

  // Invalid alarm payload: empty formName
  const invalidAlarm = alarmSchema.body.safeParse({
    formName: '',
    channels: ['email'],
  });
  assert.strictEqual(invalidAlarm.success, false, 'Empty formName should fail validation');

  // Invalid channel
  const invalidChannel = alarmSchema.body.safeParse({
    formName: 'AOC-4',
    channels: ['telegram'],
  });
  assert.strictEqual(invalidChannel.success, false, 'Invalid channel enum should fail validation');

  // 6. Schema validation for PUT /firm-settings with mcaGateway
  const firmSettingsSchema = adminSchemas['PUT /firm-settings'];
  assert.ok(firmSettingsSchema, 'admin.routes.schema must define schema for PUT /firm-settings');
  const validFirmSettings = firmSettingsSchema.body.safeParse({
    firm: {
      mcaGateway: {
        provider: 'surepass',
        apiKey: 'key_123',
        apiUrl: 'https://api.example.com',
        cacheTtlDays: 45,
      },
    },
  });
  assert.strictEqual(validFirmSettings.success, true, 'PUT /firm-settings with mcaGateway should be accepted');

  // 7. Integration of sendClientComplianceAlarm with emailService + WhatsApp + Outbox schema
  const Outbox = require('../src/models/Outbox.model');
  const sentEmails = [];
  const sentWhatsApps = [];
  let failWhatsAppWith = { success: false, reason: 'MISSING_WHATSAPP_CREDENTIALS' };
  let failEmail = false;

  const clientRepoPath = require.resolve('../src/repositories/ClientRepository');
  const profileStoragePath = require.resolve('../src/services/clientProfileStorage.service');
  const emailSvcPath = require.resolve('../src/services/email.service');
  const whatsappSvcPath = require.resolve('../src/services/whatsappIngestion.service');
  const auditSvcPath = require.resolve('../src/services/adminActionAudit.service');
  const clientCtrlPath = require.resolve('../src/controllers/client.controller');

  const originals = [
    [clientRepoPath, require.cache[clientRepoPath]],
    [profileStoragePath, require.cache[profileStoragePath]],
    [emailSvcPath, require.cache[emailSvcPath]],
    [whatsappSvcPath, require.cache[whatsappSvcPath]],
    [auditSvcPath, require.cache[auditSvcPath]],
    [clientCtrlPath, require.cache[clientCtrlPath]],
  ];

  delete require.cache[clientCtrlPath];
  require.cache[clientRepoPath] = {
    id: clientRepoPath,
    filename: clientRepoPath,
    loaded: true,
    exports: {
      findByClientId: async () => ({
        _id: '507f1f77bcf86cd799439011',
        clientId: 'CL-MCA-1',
        businessName: 'Acme <Compliance> & Co',
        businessEmail: 'alerts@acme.in',
        primaryContactNumber: '9820012345',
      }),
    },
  };
  require.cache[profileStoragePath] = {
    id: profileStoragePath,
    filename: profileStoragePath,
    loaded: true,
    exports: { clientProfileStorageService: { getClientProfile: async () => null } },
  };
  require.cache[emailSvcPath] = {
    id: emailSvcPath,
    filename: emailSvcPath,
    loaded: true,
    exports: {
      sendEmail: async (mailOptions) => {
        if (failEmail) throw new Error('Outbox write failed');
        sentEmails.push(mailOptions);
        const doc = new Outbox({ type: 'EMAIL', payload: { mailOptions } });
        const err = doc.validateSync();
        if (err) throw err;
        return { success: true, queued: true };
      },
    },
  };
  require.cache[whatsappSvcPath] = {
    id: whatsappSvcPath,
    filename: whatsappSvcPath,
    loaded: true,
    exports: {
      sendWhatsAppMessage: async (payload) => {
        sentWhatsApps.push(payload);
        return failWhatsAppWith;
      },
    },
  };
  require.cache[auditSvcPath] = {
    id: auditSvcPath,
    filename: auditSvcPath,
    loaded: true,
    exports: { logAuditEvent: async () => {} },
  };

  const { sendClientComplianceAlarm } = require('../src/controllers/client.controller');
  const mkRes = () => {
    const out = { statusCode: 200, body: null };
    const res = {
      out,
      headersSent: false,
      status(code) { out.statusCode = code; return res; },
      json(payload) { res.headersSent = true; out.body = payload; return res; },
    };
    return res;
  };

  try {
    // Case A: Email queued (valid EMAIL outbox doc, HTML escaped) + WhatsApp missing credentials -> partial 200
    const partialRes = mkRes();
    await sendClientComplianceAlarm({
      skipTransaction: true,
      user: { firmId: 'FIRM-1', role: 'Admin', _id: 'U1' },
      params: { clientId: 'CL-MCA-1' },
      body: {
        formName: 'DIR-3 KYC',
        channels: ['email', 'whatsapp'],
        customMessage: '<script>alert(1)</script>\nSubmit KYC',
      },
      ip: '127.0.0.1',
      get: () => 'test',
    }, partialRes);

    assert.strictEqual(partialRes.out.statusCode, 200);
    assert.strictEqual(partialRes.out.body.success, true);
    assert.strictEqual(partialRes.out.body.partial, true);
    assert.strictEqual(partialRes.out.body.data.emailSent, true);
    assert.strictEqual(partialRes.out.body.data.whatsappSent, false);
    assert.deepStrictEqual(partialRes.out.body.data.channelsDispatched, ['email']);
    assert.strictEqual(sentEmails.length, 1);
    assert.ok(!sentEmails[0].html.includes('<script>'), 'Custom message HTML must be escaped');
    assert.ok(sentEmails[0].html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

    // Case B: Email queue failure + WhatsApp unconfigured -> 502 error (must NOT lie about success)
    failEmail = true;
    const failedRes = mkRes();
    await sendClientComplianceAlarm({
      skipTransaction: true,
      user: { firmId: 'FIRM-1', role: 'Admin', _id: 'U1' },
      params: { clientId: 'CL-MCA-1' },
      body: { formName: 'AOC-4', channels: ['email', 'whatsapp'] },
      ip: '127.0.0.1',
      get: () => 'test',
    }, failedRes);

    assert.strictEqual(failedRes.out.statusCode, 502);
    assert.strictEqual(failedRes.out.body.success, false);
    assert.strictEqual(failedRes.out.body.data.emailSent, false);
    assert.strictEqual(failedRes.out.body.data.whatsappSent, false);

    // Case C: Both email & WhatsApp succeed -> full non-partial 200
    failEmail = false;
    failWhatsAppWith = { success: true, data: { messages: [{ id: 'wamid.1' }] } };
    const fullRes = mkRes();
    await sendClientComplianceAlarm({
      skipTransaction: true,
      user: { firmId: 'FIRM-1', role: 'Admin', _id: 'U1' },
      params: { clientId: 'CL-MCA-1' },
      body: { formName: 'MGT-7', channels: ['email', 'whatsapp'] },
      ip: '127.0.0.1',
      get: () => 'test',
    }, fullRes);

    assert.strictEqual(fullRes.out.statusCode, 200);
    assert.strictEqual(fullRes.out.body.partial, false);
    assert.deepStrictEqual(fullRes.out.body.data.channelsDispatched, ['email', 'whatsapp']);
    assert.strictEqual(fullRes.out.body.data.whatsappSent, true);
  } finally {
    for (const [modPath, entry] of originals) {
      if (entry) require.cache[modPath] = entry;
      else delete require.cache[modPath];
    }
  }

  console.log('✓ All MCA Phase 3 Features tests passed successfully!');
})();
