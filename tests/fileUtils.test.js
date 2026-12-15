#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { getMimeType, sanitizeFilename, getExtension, ensureDirectoryExists } = require('../src/utils/fileUtils');
const { cleanupTempFile, isUnderAllowedRoot } = require('../src/utils/tempFile');
const { cleanupStaleTmpUploads } = require('../src/utils/cleanupTmpUploads');

function testGetMimeType() {
  console.log('Running testGetMimeType...');
  assert.strictEqual(getMimeType('document.pdf'), 'application/pdf');
  assert.strictEqual(getMimeType('image.jpg'), 'image/jpeg');
  assert.strictEqual(getMimeType('image.jpeg'), 'image/jpeg');
  assert.strictEqual(getMimeType('image.png'), 'image/png');
  assert.strictEqual(getMimeType('image.gif'), 'image/gif');
  assert.strictEqual(getMimeType('document.doc'), 'application/msword');
  assert.strictEqual(getMimeType('document.docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.strictEqual(getMimeType('spreadsheet.xls'), 'application/vnd.ms-excel');
  assert.strictEqual(getMimeType('spreadsheet.xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.strictEqual(getMimeType('text.txt'), 'text/plain');
  assert.strictEqual(getMimeType('data.csv'), 'text/csv');
  assert.strictEqual(getMimeType('email.eml'), 'message/rfc822');
  assert.strictEqual(getMimeType('outlook.msg'), 'application/vnd.ms-outlook');

  // Case insensitivity
  assert.strictEqual(getMimeType('DOCUMENT.PDF'), 'application/pdf');
  assert.strictEqual(getMimeType('image.JPG'), 'image/jpeg');

  // Unknown extensions
  assert.strictEqual(getMimeType('unknown.xyz'), 'application/octet-stream');
  assert.strictEqual(getMimeType('no_extension'), 'application/octet-stream');
  console.log('testGetMimeType passed.');
}

function testSanitizeFilename() {
  console.log('Running testSanitizeFilename...');
  assert.strictEqual(sanitizeFilename('normal_file.txt'), 'normal_file.txt');
  assert.strictEqual(sanitizeFilename('file\nwith\rnewlines\tand\ttabs.txt'), 'filewithnewlinesandtabs.txt');
  assert.strictEqual(sanitizeFilename('file"with\'quotes.txt'), 'filewithquotes.txt');
  assert.strictEqual(sanitizeFilename('file\x07with\x08bell.txt'), 'filewithbell.txt');
  assert.strictEqual(sanitizeFilename('  spaced file.txt  '), 'spaced file.txt');

  const longName = 'a'.repeat(300) + '.txt';
  const expectedLongName = ('a'.repeat(300) + '.txt').substring(0, 255);
  assert.strictEqual(sanitizeFilename(longName), expectedLongName);

  assert.strictEqual(sanitizeFilename(null), 'download');
  assert.strictEqual(sanitizeFilename(undefined), 'download');
  assert.strictEqual(sanitizeFilename(''), 'download');
  console.log('testSanitizeFilename passed.');
}

function testGetExtension() {
  console.log('Running testGetExtension...');
  assert.strictEqual(getExtension('file.txt'), 'txt');
  assert.strictEqual(getExtension('image.png'), 'png');
  assert.strictEqual(getExtension('archive.tar.gz'), 'gz');
  assert.strictEqual(getExtension('no_extension'), '');
  assert.strictEqual(getExtension(null), '');
  assert.strictEqual(getExtension(undefined), '');
  assert.strictEqual(getExtension(''), '');
  console.log('testGetExtension passed.');
}

async function testEnsureDirectoryExists() {
  console.log('Running testEnsureDirectoryExists...');

  const originalMkdir = fs.promises.mkdir;

  try {
    let mkdirCalled = false;
    let mkdirPath = null;
    let mkdirOptions = null;

    fs.promises.mkdir = async (dir, options) => {
      mkdirCalled = true;
      mkdirPath = dir;
      mkdirOptions = options;
      return Promise.resolve();
    };

    await ensureDirectoryExists('/new/dir');
    assert.strictEqual(mkdirCalled, true, 'fs.promises.mkdir should be called');
    assert.strictEqual(mkdirPath, '/new/dir');
    assert.deepStrictEqual(mkdirOptions, { recursive: true });

    console.log('testEnsureDirectoryExists passed.');
  } finally {
    // Restore original functions
    fs.promises.mkdir = originalMkdir;
  }
}

async function testCleanupTempFile() {
  console.log('Running testCleanupTempFile (hardening checks)...');

  // 1. Rejects invalid inputs
  assert.strictEqual(await cleanupTempFile(null), false);
  assert.strictEqual(await cleanupTempFile(''), false);
  assert.strictEqual(await cleanupTempFile(123), false);

  // 2. Refuses to delete files outside allowed roots (e.g. project files)
  const projectFile = path.resolve(__dirname, '../package.json');
  assert.strictEqual(isUnderAllowedRoot(projectFile), false);
  assert.strictEqual(await cleanupTempFile(projectFile), false);
  // Verify package.json still exists
  assert.strictEqual(fs.existsSync(projectFile), true);

  // 3. Allows valid temp root paths
  const tempFilePath = path.join(os.tmpdir(), `docketra-test-${Date.now()}.tmp`);
  assert.strictEqual(isUnderAllowedRoot(tempFilePath), true);

  // Create real temp file and verify cleanup
  fs.writeFileSync(tempFilePath, 'temporary content');
  assert.strictEqual(fs.existsSync(tempFilePath), true);
  const deleted = await cleanupTempFile(tempFilePath);
  assert.strictEqual(deleted, true);
  assert.strictEqual(fs.existsSync(tempFilePath), false);

  // 4. Handles already deleted or non-existent file cleanly
  const nonExistent = path.join(os.tmpdir(), `docketra-missing-${Date.now()}.tmp`);
  assert.strictEqual(await cleanupTempFile(nonExistent), false);

  console.log('testCleanupTempFile passed.');
}

async function testCleanupStaleTmpUploads() {
  console.log('Running testCleanupStaleTmpUploads...');
  const tmpUploadsDir = path.resolve(__dirname, '../uploads/tmp');
  fs.mkdirSync(tmpUploadsDir, { recursive: true });

  const staleFile = path.join(tmpUploadsDir, `stale-${Date.now()}.tmp`);
  fs.writeFileSync(staleFile, 'stale content');

  // Set file mtime to 2 days ago
  const twoDaysAgo = (Date.now() - (48 * 60 * 60 * 1000)) / 1000;
  fs.utimesSync(staleFile, twoDaysAgo, twoDaysAgo);

  const deletedCount = await cleanupStaleTmpUploads(24 * 60 * 60 * 1000);
  assert.strictEqual(deletedCount >= 1, true, 'Should delete stale file');
  assert.strictEqual(fs.existsSync(staleFile), false, 'Stale file should no longer exist');

  console.log('testCleanupStaleTmpUploads passed.');
}

async function testPublicUploadCleanupAndHtmlEscaping() {
  console.log('Running testPublicUploadCleanupAndHtmlEscaping...');
  const { escapeHtml } = require('../src/utils/html.utils');
  assert.strictEqual(
    escapeHtml('<img src=x onerror="alert(1)"> & \'quote\''),
    '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;quote&#39;'
  );

  // Stub bcrypt before loading uploadSession.controller / service
  const bcryptPath = require.resolve('bcrypt');
  const originalBcrypt = require.cache[bcryptPath];
  require.cache[bcryptPath] = {
    id: bcryptPath,
    filename: bcryptPath,
    loaded: true,
    exports: { compare: async () => true, hash: async (v) => v },
  };

  const privateDir = path.resolve(__dirname, '../uploads/private');
  fs.mkdirSync(privateDir, { recursive: true });
  const rejectedUploadPath = path.join(privateDir, `rejected-${Date.now()}.exe`);
  fs.writeFileSync(rejectedUploadPath, 'bad-bytes');

  const emailSvcPath = require.resolve('../src/services/email.service');
  const originalEmail = require.cache[emailSvcPath];
  const caseIdPath = require.resolve('../src/utils/caseIdentifier');
  const originalCaseId = require.cache[caseIdPath];
  const reposPath = require.resolve('../src/repositories');
  const originalRepos = require.cache[reposPath];
  const uploadSvcPath = require.resolve('../src/services/uploadSession.service');
  const originalUploadSvc = require.cache[uploadSvcPath];
  const emailCapPath = require.resolve('../src/models/EmailCapture.model');
  const originalEmailCap = require.cache[emailCapPath];
  const commentPath = require.resolve('../src/models/Comment.model');
  const originalComment = require.cache[commentPath];
  const ctrlPath = require.resolve('../src/controllers/uploadSession.controller');
  const originalCtrl = require.cache[ctrlPath];

  const sentEmails = [];
  try {
    // 1. enforceUploadSecurity cleans up rejected disk file
    const { enforceUploadSecurity } = require('../src/middleware/uploadProtection.middleware');
    const secRes = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { return this; } };
    await enforceUploadSecurity({
      file: { path: rejectedUploadPath, originalname: 'bad.exe', mimetype: 'application/x-msdownload', size: 9 },
    }, secRes, () => {});
    assert.strictEqual(secRes.statusCode, 400);
    assert.strictEqual(fs.existsSync(rejectedUploadPath), false, 'enforceUploadSecurity must delete rejected file');

    // 2. uploadDocument cleans up disk file on validation / token error
    const rejectedControllerPath = path.join(privateDir, `rejected-ctrl-${Date.now()}.txt`);
    fs.writeFileSync(rejectedControllerPath, 'not-a-pdf');

    delete require.cache[ctrlPath];
    require.cache[emailSvcPath] = {
      id: emailSvcPath,
      filename: emailSvcPath,
      loaded: true,
      exports: { sendEmail: async (payload) => { sentEmails.push(payload); return { success: true }; } },
    };
    require.cache[caseIdPath] = {
      id: caseIdPath,
      filename: caseIdPath,
      loaded: true,
      exports: { resolveCaseIdentifier: async () => 'INT-1' },
    };
    require.cache[reposPath] = {
      id: reposPath,
      filename: reposPath,
      loaded: true,
      exports: {
        CaseRepository: {
          findByInternalId: async () => ({
            caseId: 'CASE-HTML',
            firmId: 'FIRM-1',
            title: '<script>evilTitle()</script>',
            clientEmail: 'client@example.com',
          }),
          updateByCaseId: async () => {},
        },
      },
    };
    require.cache[uploadSvcPath] = {
      id: uploadSvcPath,
      filename: uploadSvcPath,
      loaded: true,
      exports: {
        createUploadSession: async () => ({ token: 'tok-safe', expiresAt: new Date(Date.now() + 3600_000) }),
        validateUploadSession: async () => { throw new Error('Invalid token'); },
        rotateUploadSessionPin: async () => {},
      },
    };
    require.cache[emailCapPath] = {
      id: emailCapPath,
      filename: emailCapPath,
      loaded: true,
      exports: { create: async () => ({}) },
    };
    require.cache[commentPath] = {
      id: commentPath,
      filename: commentPath,
      loaded: true,
      exports: { create: async () => ({}) },
    };

    const { uploadDocument, generateUploadLink } = require('../src/controllers/uploadSession.controller');
    const upRes = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await uploadDocument({
      params: { token: 'bad' },
      body: {},
      file: { path: rejectedControllerPath, mimetype: 'text/plain', size: 9, originalname: 'bad.txt' },
    }, upRes);
    assert.strictEqual(upRes.statusCode, 400);
    assert.strictEqual(fs.existsSync(rejectedControllerPath), false, 'uploadDocument must delete temp file on rejection');

    // 3. generateUploadLink escapes HTML in customBody and clientMessage/title
    const linkResA = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await generateUploadLink({
      params: { caseId: 'CASE-HTML' },
      get: () => 'localhost',
      user: { firmId: 'FIRM-1', role: 'Admin', email: 'a@firm.com', name: '<b>Admin</b>', firmName: '<Firm>' },
      body: {
        sendEmail: true,
        customBody: 'Hello <script>alert(1)</script>\n[Upload Link]',
      },
    }, linkResA);
    assert.strictEqual(linkResA.statusCode, 200);
    assert.strictEqual(sentEmails.length, 1);
    assert.ok(!sentEmails[0].html.includes('<script>alert(1)</script>'));
    assert.ok(sentEmails[0].html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(sentEmails[0].html.includes('/upload/tok-safe'), 'Upload Link placeholder should still expand');

    const linkResB = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await generateUploadLink({
      params: { caseId: 'CASE-HTML' },
      get: () => 'localhost',
      user: { firmId: 'FIRM-1', role: 'Admin', email: 'a@firm.com', name: '<b>Admin</b>', firmName: '<Firm>' },
      body: {
        sendEmail: true,
        clientMessage: '<img src=x onerror=alert(2)>',
      },
    }, linkResB);
    assert.strictEqual(sentEmails.length, 2);
    assert.ok(!sentEmails[1].html.includes('<script>evilTitle()</script>'));
    assert.ok(!sentEmails[1].html.includes('<img src=x onerror=alert(2)>'));
    assert.ok(sentEmails[1].html.includes('&lt;img src=x onerror=alert(2)&gt;'));
  } finally {
    if (originalBcrypt) require.cache[bcryptPath] = originalBcrypt;
    else delete require.cache[bcryptPath];
    if (originalEmail) require.cache[emailSvcPath] = originalEmail;
    else delete require.cache[emailSvcPath];
    if (originalCaseId) require.cache[caseIdPath] = originalCaseId;
    else delete require.cache[caseIdPath];
    if (originalRepos) require.cache[reposPath] = originalRepos;
    else delete require.cache[reposPath];
    if (originalUploadSvc) require.cache[uploadSvcPath] = originalUploadSvc;
    else delete require.cache[uploadSvcPath];
    if (originalEmailCap) require.cache[emailCapPath] = originalEmailCap;
    else delete require.cache[emailCapPath];
    if (originalComment) require.cache[commentPath] = originalComment;
    else delete require.cache[commentPath];
    if (originalCtrl) require.cache[ctrlPath] = originalCtrl;
    else delete require.cache[ctrlPath];
  }
  console.log('testPublicUploadCleanupAndHtmlEscaping passed.');
}

async function run() {
  try {
    testGetMimeType();
    testSanitizeFilename();
    testGetExtension();
    await testEnsureDirectoryExists();
    await testCleanupTempFile();
    await testCleanupStaleTmpUploads();
    await testPublicUploadCleanupAndHtmlEscaping();
    console.log('All fileUtils tests passed.');
  } catch (err) {
    console.error('Test failed:', err);
    process.exit(1);
  }
}

run();
