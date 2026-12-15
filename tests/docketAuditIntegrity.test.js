#!/usr/bin/env node
const assert = require('assert');
const DocketAudit = require('../src/models/DocketAudit.model');
const docketAuditService = require('../src/services/docketAudit.service');
const mongoose = require('mongoose');
const Case = require('../src/models/Case.model');
const Client = require('../src/models/Client.model');
const Comment = require('../src/models/Comment.model');
const UploadSession = require('../src/models/UploadSession.model');
const emailService = require('../src/services/email.service');
const { reopenDuePending, processExpiredPendedDockets } = require('../src/services/docketWorkflow.service');
const { REASON_CODES } = require('../src/services/pilotDiagnostics.service');

async function testCanonicalAuditShape() {
  const originalCreate = DocketAudit.create;
  let captured = null;

  try {
    DocketAudit.create = async (rows) => {
      captured = Array.isArray(rows) ? rows[0] : rows;
      return rows;
    };

    await docketAuditService.logDocketEvent({
      docketId: 'CASE-1',
      firmId: 'FIRM-1',
      event: 'status_changed',
      userId: 'x101',
      userRole: 'admin',
      fromState: 'IN_PROGRESS',
      toState: 'QC_PENDING',
      metadata: { reasonCode: 'QC_REQUESTED', source: 'unit-test' },
    });

    assert.ok(captured);
    assert.strictEqual(captured.entityType, 'docket');
    assert.strictEqual(captured.entityId, 'CASE-1');
    assert.strictEqual(captured.action, 'STATUS_CHANGED');
    assert.strictEqual(captured.actorId, 'X101');
    assert.strictEqual(captured.actorRole, 'ADMIN');
    assert.strictEqual(captured.reasonCode, 'QC_REQUESTED');
  } finally {
    DocketAudit.create = originalCreate;
  }
}

async function testReopenMovesToWorkbenchWithAudit() {
  const originalMongoUri = process.env.MONGO_URI;
  const originalMongodbUri = process.env.MONGODB_URI;
  delete process.env.MONGO_URI;
  delete process.env.MONGODB_URI;

  const originalFind = Case.find;
  const originalUpdateOne = Case.updateOne;
  const originalLogDocketEvent = docketAuditService.logDocketEvent;
  const originalCreateLog = docketAuditService.createLog;

  const originalReadyState = mongoose.connection.readyState;

  let updatePayload = null;
  let observedFindFilter = null;
  const observed = [];

  try {
    mongoose.connection.readyState = 1;
    Case.find = async (filter) => {
      observedFindFilter = filter;
      return [{
        _id: 'doc-1',
        caseId: 'CASE-2',
        firmId: 'FIRM-2',
        status: 'PENDING',
        pendingUntil: new Date(Date.now() - 1000),
      }];
    };

    Case.updateOne = async (_filter, update) => {
      updatePayload = update;
      return { acknowledged: true, modifiedCount: 1 };
    };

    docketAuditService.logDocketEvent = async (payload) => {
      observed.push({ kind: 'canonical', payload });
      return payload;
    };
    docketAuditService.createLog = async (payload) => {
      observed.push({ kind: 'legacy', payload });
      return payload;
    };

    const result = await reopenDuePending({ enforceWorkingDays: false });
    assert.ok(
      observedFindFilter?.status === 'PENDING' ||
      (observedFindFilter?.status?.$in && observedFindFilter.status.$in.includes('PENDING')) ||
      (observedFindFilter?.status?.$in && observedFindFilter.status.$in.includes('PEND'))
    );
    assert.ok(observedFindFilter?.$or?.[0]?.reopenAt?.$lte instanceof Date);
    assert.ok(observedFindFilter?.$or?.[1]?.pendingUntil?.$lte instanceof Date);
    assert.strictEqual(result.count, 1);
    assert.strictEqual(result.docketIds[0], 'CASE-2');
    assert.ok(updatePayload?.$set);
    assert.strictEqual(updatePayload.$set.state, 'IN_WB');
    assert.strictEqual(updatePayload.$set.queueType, 'GLOBAL');
    assert.strictEqual(updatePayload.$set.assignedToXID, null);
    assert.strictEqual(updatePayload.$set.status, 'UNASSIGNED');
    assert.strictEqual(updatePayload.$set.lifecycle, 'ACTIVE');

    const canonical = observed.find((entry) => entry.kind === 'canonical');
    assert.ok(canonical);
    assert.strictEqual(canonical.payload.toState, 'AVAILABLE');
    assert.strictEqual(canonical.payload.metadata.reasonCode, REASON_CODES.AUTO_REOPEN_DUE);
  } finally {
    if (originalMongoUri) process.env.MONGO_URI = originalMongoUri;
    if (originalMongodbUri) process.env.MONGODB_URI = originalMongodbUri;
    mongoose.connection.readyState = originalReadyState;

    Case.find = originalFind;
    Case.updateOne = originalUpdateOne;
    docketAuditService.logDocketEvent = originalLogDocketEvent;
    docketAuditService.createLog = originalCreateLog;
  }
}

async function testConcurrentReopenClaimsOnce() {
  const originalMongoUri = process.env.MONGO_URI;
  const originalMongodbUri = process.env.MONGODB_URI;
  delete process.env.MONGO_URI;
  delete process.env.MONGODB_URI;

  const originalFind = Case.find;
  const originalUpdateOne = Case.updateOne;
  const originalLogDocketEvent = docketAuditService.logDocketEvent;
  const originalCreateLog = docketAuditService.createLog;

  const originalReadyState = mongoose.connection.readyState;
  let auditCount = 0;
  let docStatus = 'PENDING';

  try {
    mongoose.connection.readyState = 1;
    Case.find = async () => [{
      _id: 'doc-race',
      caseId: 'CASE-RACE',
      firmId: 'FIRM-RACE',
      status: docStatus,
      pendingUntil: new Date(Date.now() - 1000),
    }];
    Case.updateOne = async (filter, update) => {
      const allowedStatuses = filter?.status?.$in || [];
      if (!allowedStatuses.includes(docStatus)) {
        return { acknowledged: true, modifiedCount: 0 };
      }
      docStatus = update?.$set?.status || 'UNASSIGNED';
      return { acknowledged: true, modifiedCount: 1 };
    };
    docketAuditService.logDocketEvent = async (payload) => {
      auditCount += 1;
      return payload;
    };
    docketAuditService.createLog = async (payload) => payload;

    const [resA, resB] = await Promise.all([
      reopenDuePending({ enforceWorkingDays: false }),
      reopenDuePending({ enforceWorkingDays: false }),
    ]);

    assert.strictEqual(resA.count + resB.count, 1);
    assert.strictEqual(auditCount, 1);
  } finally {
    if (originalMongoUri) process.env.MONGO_URI = originalMongoUri;
    if (originalMongodbUri) process.env.MONGODB_URI = originalMongodbUri;
    mongoose.connection.readyState = originalReadyState;
    Case.find = originalFind;
    Case.updateOne = originalUpdateOne;
    docketAuditService.logDocketEvent = originalLogDocketEvent;
    docketAuditService.createLog = originalCreateLog;
  }
}

async function testConcurrentExpiredPendedSessionsClaimOnce() {
  const originalFindOneAndUpdate = UploadSession.findOneAndUpdate;
  const originalSessionUpdateOne = UploadSession.updateOne;
  const originalCaseFindOne = Case.findOne;
  const originalCaseUpdateOne = Case.updateOne;
  const originalCommentCreate = Comment.create;
  const originalSendEmail = emailService.sendEmail;
  const originalLogDocketEvent = docketAuditService.logDocketEvent;
  const originalCreateLog = docketAuditService.createLog;

  let sessionActive = true;
  let caseStatus = 'PENDING';
  let emailsSent = 0;
  let capturedEmailHtml = '';
  let commentsCreated = 0;
  let auditsWritten = 0;

  try {
    UploadSession.findOneAndUpdate = async (filter, update) => {
      if (!filter?.isActive || !sessionActive) return null;
      sessionActive = false;
      return {
        _id: 'sess-race',
        firmId: 'FIRM-RACE',
        docketId: 'CASE-SESS',
        token: 'tok-1',
        senderEmail: 'client@example.com',
        clientMessage: '<script>xss()</script>',
        reminderSent: false,
        isActive: !update?.$set?.isActive === false ? true : false,
      };
    };
    UploadSession.updateOne = async () => ({ acknowledged: true, modifiedCount: 1 });
    Case.findOne = async () => ({
      _id: 'case-sess-1',
      caseId: 'CASE-SESS',
      caseNumber: 'CASE-SESS',
      firmId: 'FIRM-RACE',
      status: caseStatus,
      assignedToXID: null,
    });
    Case.updateOne = async (filter, update) => {
      if (filter?.status !== caseStatus) return { acknowledged: true, modifiedCount: 0 };
      caseStatus = update?.$set?.status;
      return { acknowledged: true, modifiedCount: 1 };
    };
    Comment.create = async () => { commentsCreated += 1; return {}; };
    emailService.sendEmail = async (payload) => { emailsSent += 1; capturedEmailHtml = payload?.html || ''; return { success: true }; };
    docketAuditService.logDocketEvent = async (payload) => { auditsWritten += 1; return payload; };
    docketAuditService.createLog = async (payload) => payload;

    const [resA, resB] = await Promise.all([
      processExpiredPendedDockets(),
      processExpiredPendedDockets(),
    ]);

    assert.strictEqual(resA.processedCount + resB.processedCount, 1);
    assert.strictEqual(emailsSent, 1);
    assert.ok(!capturedEmailHtml.includes('<script>xss()</script>'));
    assert.ok(capturedEmailHtml.includes('&lt;script&gt;xss()&lt;/script&gt;'));
    assert.strictEqual(commentsCreated, 1);
    assert.strictEqual(auditsWritten, 1);
  } finally {
    UploadSession.findOneAndUpdate = originalFindOneAndUpdate;
    UploadSession.updateOne = originalSessionUpdateOne;
    Case.findOne = originalCaseFindOne;
    Case.updateOne = originalCaseUpdateOne;
    Comment.create = originalCommentCreate;
    emailService.sendEmail = originalSendEmail;
    docketAuditService.logDocketEvent = originalLogDocketEvent;
    docketAuditService.createLog = originalCreateLog;
  }
}

async function run() {
  try {
    await testCanonicalAuditShape();
    await testReopenMovesToWorkbenchWithAudit();
    await testConcurrentReopenClaimsOnce();
    await testConcurrentExpiredPendedSessionsClaimOnce();
    console.log('Docket audit integrity tests passed.');
  } catch (error) {
    console.error('Docket audit integrity tests failed:', error);
    process.exit(1);
  }
}

run();
