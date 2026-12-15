#!/usr/bin/env node
'use strict';

const assert = require('assert');
const mongoose = require('mongoose');

const Case = require('../src/models/Case.model');
const Client = require('../src/models/Client.model');
const DocketException = require('../src/models/DocketException.model');

const controllerPath = require.resolve('../src/controllers/clientPortal.controller');

function freshController() {
  delete require.cache[controllerPath];
  return require('../src/controllers/clientPortal.controller');
}

// 1. Verify correct state mapping from internal docket detailed states to client-safe statuses
async function testStateMapping() {
  const originalFindCase = Case.find;
  const originalCountCase = Case.countDocuments;
  const originalFindClient = Client.find;
  const originalFindException = DocketException.find;

  Client.find = () => ({
    select: () => ({
      lean: async () => [],
    }),
  });

  DocketException.find = () => ({
    lean: async () => [],
  });

  const now = new Date();
  const casesMock = [
    {
      caseId: 'DCK-00041',
      title: 'GST Return filing',
      status: 'FILED',
      compliance_state: 'filed',
      obligation_period: 'Q1-2026',
    },
    {
      caseId: 'DCK-00042',
      title: 'TDS Preparation',
      status: 'OPEN',
      compliance_state: 'under_preparation',
    },
    {
      caseId: 'DCK-00043',
      title: 'PAN Card Registration',
      status: 'QC_PENDING',
      approval_stage: { status: 'pending' },
    },
    {
      caseId: 'DCK-00044',
      title: 'PF Audit',
      status: 'PENDING',
      pendingReason: 'waiting_client',
      compliance_state: 'awaiting_client',
      checklist: [{ title: 'PAN Copy', completed: false, status: 'requested' }],
    },
    {
      caseId: 'DCK-00045',
      title: 'Corporate Tax',
      status: 'OPEN',
      blockerType: 'portal_error',
    },
    {
      caseId: 'DCK-00046',
      title: 'Filing audit report',
      status: 'RESOLVED',
    },
  ];

  Case.find = () => ({
    select: () => ({
      sort: () => ({
        skip: () => ({
          limit: () => ({
            lean: async () => casesMock,
          }),
        }),
      }),
    }),
  });
  Case.countDocuments = async () => casesMock.length;

  const req = {
    query: { page: '1', limit: '10' },
    user: {
      firmId: new mongoose.Types.ObjectId(),
      role: 'ADMIN',
      restrictedClientIds: [],
    },
  };

  let jsonResult;
  const res = {
    json: function (data) {
      jsonResult = data;
      return this;
    },
  };

  try {
    const controller = freshController();
    await controller.getClientStatusView(req, res);

    assert.strictEqual(jsonResult.success, true);
    assert.strictEqual(jsonResult.data.length, 6);

    const filed = jsonResult.data.find((c) => c.caseId === 'DCK-00041');
    assert.strictEqual(filed.status, 'filed');

    const prep = jsonResult.data.find((c) => c.caseId === 'DCK-00042');
    assert.strictEqual(prep.status, 'under_preparation');

    const approval = jsonResult.data.find((c) => c.caseId === 'DCK-00043');
    assert.strictEqual(approval.status, 'awaiting_approval');

    const requested = jsonResult.data.find((c) => c.caseId === 'DCK-00044');
    assert.strictEqual(requested.status, 'requested_from_client');
    assert.strictEqual(requested.nextAction, 'Please upload: PAN Copy');
    assert.strictEqual(requested.documentRequestLink, '/clients/upload/DCK-00044');

    const portalIssue = jsonResult.data.find((c) => c.caseId === 'DCK-00045');
    assert.strictEqual(portalIssue.status, 'portal_issue');

    const closed = jsonResult.data.find((c) => c.caseId === 'DCK-00046');
    assert.strictEqual(closed.status, 'closed');

    // 2. Information Hiding Assertion: Make sure private review comments, staff workloads, and budgets are stripped out
    jsonResult.data.forEach((item) => {
      assert.strictEqual(item.createdByXID, undefined);
      assert.strictEqual(item.assignedToXID, undefined);
      assert.strictEqual(item.notes, undefined);
      assert.strictEqual(item.actualCost, undefined);
      assert.strictEqual(item.estimatedBudget, undefined);
      assert.strictEqual(item.qc, undefined);
      assert.strictEqual(item.approval_history, undefined);
    });

    console.log('✓ Case status state mappings and information hiding verified');
  } finally {
    Case.find = originalFindCase;
    Case.countDocuments = originalCountCase;
    Client.find = originalFindClient;
    DocketException.find = originalFindException;
  }
}

// 3. Verify strict role and visibility boundaries
async function testRoleAndVisibilityBoundaries() {
  const originalFindClient = Client.find;
  const originalFindCase = Case.find;
  const originalCountCase = Case.countDocuments;
  const originalFindOneCase = Case.findOne;
  const originalFindOneClient = Client.findOne;
  const originalFindException = DocketException.find;

  DocketException.find = () => ({
    lean: async () => [],
  });

  const allowedClientObjId = new mongoose.Types.ObjectId();
  const restrictedClientObjId = new mongoose.Types.ObjectId();

  Client.find = () => ({
    select: () => ({
      lean: async () => [{ _id: restrictedClientObjId }], // C000104 is restricted
    }),
  });

  let capturedQuery = null;
  Case.find = (query) => {
    capturedQuery = query;
    return {
      select: () => ({
        sort: () => ({
          skip: () => ({
            limit: () => ({
              lean: async () => [],
            }),
          }),
        }),
      }),
    };
  };
  Case.countDocuments = async () => 0;

  const req = {
    query: { page: '1', limit: '10' },
    user: {
      firmId: new mongoose.Types.ObjectId(),
      role: 'USER',
      defaultClientId: allowedClientObjId,
      clientAccess: [],
      restrictedClientIds: ['C000104'],
    },
  };

  let jsonResult;
  const res = {
    json: function (data) {
      jsonResult = data;
      return this;
    },
  };

  try {
    const controller = freshController();
    await controller.getClientStatusView(req, res);

    assert.strictEqual(jsonResult.success, true);
    assert.ok(capturedQuery);

    // Verify client user filter: restricted only to allowed list and excluding restricted ones
    assert.ok(capturedQuery.clientId);
    assert.ok(capturedQuery.clientId.$in);
    assert.strictEqual(String(capturedQuery.clientId.$in[0]), allowedClientObjId.toString());

    // Verify IDOR protection: requesting an unassigned clientId returns 403
    const unallowedClientObjId = new mongoose.Types.ObjectId();
    let idorStatusCode = 200;
    let idorJson = null;
    const idorRes = {
      status: function (code) {
        idorStatusCode = code;
        return this;
      },
      json: function (data) {
        idorJson = data;
        return this;
      },
    };
    const idorReq = {
      query: { page: '1', limit: '10', clientId: unallowedClientObjId.toString() },
      user: {
        firmId: req.user.firmId,
        role: 'USER',
        defaultClientId: allowedClientObjId,
        clientAccess: [],
        restrictedClientIds: ['C000104'],
      },
    };
    await controller.getClientStatusView(idorReq, idorRes);
    assert.strictEqual(idorStatusCode, 403);
    assert.strictEqual(idorJson.success, false);
    assert.strictEqual(idorJson.message, 'Access denied to this client');

    // Verify individual detail lookups
    const detailCase = {
      caseId: 'DCK-00047',
      clientId: 'C000104', // Restricted
    };

    Case.findOne = () => ({
      lean: async () => detailCase,
    });

    let detailJson;
    const detailRes = {
      status: function (code) {
        this.statusCode = code;
        return this;
      },
      json: function (data) {
        detailJson = data;
        return this;
      },
    };

    const detailReq = {
      params: { caseId: 'DCK-00047' },
      user: {
        firmId: new mongoose.Types.ObjectId(),
        role: 'USER',
        restrictedClientIds: ['C000104'],
      },
    };

    await controller.getClientStatusViewByCaseId(detailReq, detailRes);
    assert.strictEqual(detailRes.statusCode, 403);
    assert.strictEqual(detailJson.success, false);
    assert.strictEqual(detailJson.code, 'CLIENT_ACCESS_RESTRICTED');

    console.log('✓ Strict role and client visibility boundaries verified');
  } finally {
    Client.find = originalFindClient;
    Case.find = originalFindCase;
    Case.countDocuments = originalCountCase;
    Case.findOne = originalFindOneCase;
    Client.findOne = originalFindOneClient;
    DocketException.find = originalFindException;
  }
}

async function testFilteredStatusPagination() {
  const originalFindClient = Client.find;
  const originalFindCase = Case.find;
  const originalCountCase = Case.countDocuments;
  const originalFindException = DocketException.find;

  const id1 = new mongoose.Types.ObjectId();
  const id2 = new mongoose.Types.ObjectId();
  const id3 = new mongoose.Types.ObjectId();
  const id4 = new mongoose.Types.ObjectId();
  const id5 = new mongoose.Types.ObjectId();

  const allCases = [
    { _id: id1, caseId: 'DCK-1', title: 'Filed 1', status: 'FILED' },
    { _id: id2, caseId: 'DCK-2', title: 'Open normal', status: 'OPEN', compliance_state: 'under_preparation' },
    { _id: id3, caseId: 'DCK-3', title: 'Filed 2', status: 'FILED' },
    { _id: id4, caseId: 'DCK-4', title: 'Open w/ portal issue ex', status: 'OPEN', compliance_state: 'under_preparation' },
    { _id: id5, caseId: 'DCK-5', title: 'Filed 3', status: 'FILED' },
  ];

  const activeExceptions = [
    { caseInternalId: id4, exceptionType: 'portal_issue', status: 'open' },
  ];

  const matchesCondition = (doc, cond) => {
    if (!cond || typeof cond !== 'object') return true;
    return Object.entries(cond).every(([key, val]) => {
      if (key === '$and') return val.every((c) => matchesCondition(doc, c));
      if (key === '$or') return val.some((c) => matchesCondition(doc, c));
      if (key === '$nor') return !val.some((c) => matchesCondition(doc, c));
      if (key === 'firmId' || key === 'clientId') return true;
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const docVal = key === 'approval_stage.status' ? doc.approval_stage?.status : doc[key];
        if ('$in' in val) return val.$in.some((v) => String(v) === String(docVal));
        if ('$nin' in val) {
          if ('$exists' in val && val.$exists && docVal === undefined) return false;
          return !val.$nin.some((v) => String(v) === String(docVal));
        }
        return true;
      }
      return String(doc[key]) === String(val);
    });
  };

  Client.find = () => ({ select: () => ({ lean: async () => [] }) });
  DocketException.find = () => ({ lean: async () => activeExceptions });
  Case.find = (query) => {
    const matched = allCases.filter((c) => matchesCondition(c, query));
    return {
      select: () => ({
        sort: () => ({
          skip: (s) => ({
            limit: (l) => ({
              lean: async () => matched.slice(s, s + l),
            }),
          }),
        }),
      }),
    };
  };
  Case.countDocuments = async (query) => allCases.filter((c) => matchesCondition(c, query)).length;

  try {
    const controller = freshController();
    let resPayload;
    const res = { json(data) { resPayload = data; return this; } };

    // Request page 2 (limit 2) filtered to status=filed -> 3 total matching, page 2 has DCK-5 and total=3, pages=2
    await controller.getClientStatusView({
      query: { page: '2', limit: '2', status: 'filed' },
      user: { firmId: new mongoose.Types.ObjectId(), role: 'ADMIN' },
    }, res);
    assert.strictEqual(resPayload.success, true);
    assert.strictEqual(resPayload.data.length, 1);
    assert.strictEqual(resPayload.data[0].caseId, 'DCK-5');
    assert.strictEqual(resPayload.pagination.total, 3);
    assert.strictEqual(resPayload.pagination.page, 2);
    assert.strictEqual(resPayload.pagination.limit, 2);
    assert.strictEqual(resPayload.pagination.pages, 2);

    // Filter status=portal_issue includes DCK-4 via active exception override
    await controller.getClientStatusView({
      query: { page: '1', limit: '10', status: 'portal_issue' },
      user: { firmId: new mongoose.Types.ObjectId(), role: 'ADMIN' },
    }, res);
    assert.strictEqual(resPayload.data.length, 1);
    assert.strictEqual(resPayload.data[0].caseId, 'DCK-4');
    assert.strictEqual(resPayload.data[0].status, 'portal_issue');
    assert.strictEqual(resPayload.pagination.total, 1);

    // Filter status=under_preparation excludes DCK-4 because portal_issue exception overrides it
    await controller.getClientStatusView({
      query: { page: '1', limit: '10', status: 'under_preparation' },
      user: { firmId: new mongoose.Types.ObjectId(), role: 'ADMIN' },
    }, res);
    assert.strictEqual(resPayload.data.length, 1);
    assert.strictEqual(resPayload.data[0].caseId, 'DCK-2');
    assert.strictEqual(resPayload.pagination.total, 1);

    console.log('✓ Filtered client portal status pagination and exception-override parity verified');
  } finally {
    Client.find = originalFindClient;
    Case.find = originalFindCase;
    Case.countDocuments = originalCountCase;
    DocketException.find = originalFindException;
  }
}

async function run() {
  console.log('Running Client Portal Status View integration tests...');
  try {
    await testStateMapping();
    await testRoleAndVisibilityBoundaries();
    await testFilteredStatusPagination();
    console.log('All Client Portal Status View integration tests passed successfully!');
  } catch (error) {
    console.error('Client Portal Status View tests failed:', error);
    process.exit(1);
  }
}

run();
