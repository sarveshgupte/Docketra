#!/usr/bin/env node
'use strict';

const assert = require('assert');
const { validateRequest } = require('../src/middleware/requestValidation.middleware');
const searchSchemas = require('../src/schemas/search.routes.schema');

const controllerPath = require.resolve('../src/controllers/search.controller');
const casePath = require.resolve('../src/models/Case.model');
const commentPath = require.resolve('../src/models/Comment.model');
const attachmentPath = require.resolve('../src/models/Attachment.model');
const auditPath = require.resolve('../src/services/auditLog.service');
const tenantScopePath = require.resolve('../src/utils/tenantScope');

const originals = new Map([
  [controllerPath, require.cache[controllerPath]],
  [casePath, require.cache[casePath]],
  [commentPath, require.cache[commentPath]],
  [attachmentPath, require.cache[attachmentPath]],
  [auditPath, require.cache[auditPath]],
  [tenantScopePath, require.cache[tenantScopePath]],
]);

async function run() {
  const limitCalls = [];
  const sortCalls = [];
  let relatedInList = [];

  const mkChain = (rows) => {
    let queryLimit = rows.length;
    const q = {
      select: () => q,
      sort: (arg) => {
        sortCalls.push(arg);
        return q;
      },
      limit: (n) => {
        limitCalls.push(n);
        queryLimit = n;
        return q;
      },
      skip: () => q,
      lean: async () => rows.slice(0, queryLimit),
    };
    return q;
  };

  try {
    // 1. Schema validation coerces and bounds GET /?limit=
    const mw = validateRequest(searchSchemas['GET /']);
    const schemaReq = { body: {}, params: {}, query: { q: '2026', limit: '25' } };
    let nextCalled = false;
    mw(schemaReq, { status: () => ({ json: () => {} }) }, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true);
    assert.strictEqual(schemaReq.query.limit, 25);

    const directCases = Array.from({ length: 120 }, (_, i) => ({
      caseId: `C-DIRECT-${i}`,
      title: `Case ${i}`,
      status: 'Open',
      category: 'CAT1',
      clientId: 'CL1',
      clientName: 'Alpha',
      createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
      createdBy: 'X1',
    }));

    require.cache[casePath] = {
      exports: {
        find: (query) => {
          if (query.$and?.[0]?.caseId?.$in || query.caseId?.$in) {
            relatedInList = query.$and?.[0]?.caseId?.$in || query.caseId?.$in;
            return mkChain([{ caseId: 'C-REL-1', title: 'Related', status: 'Open', category: 'CAT1', clientName: 'Alpha', createdAt: new Date('2026-06-01T00:00:00Z'), createdBy: 'X1' }]);
          }
          return mkChain(directCases);
        },
      },
    };
    require.cache[commentPath] = {
      exports: {
        find: (query) => {
          if (query.$text && query.$text.$search === 'fallback') {
            throw new Error('Text index unavailable');
          }
          return mkChain(Array.from({ length: 120 }, (_, i) => ({ caseId: `C-CMT-${i}` })));
        },
      },
    };
    require.cache[attachmentPath] = {
      exports: {
        find: () => mkChain(Array.from({ length: 120 }, (_, i) => ({ caseId: `C-ATT-${i}` }))),
      },
    };
    require.cache[auditPath] = { exports: { logCaseListViewed: async () => {} } };
    require.cache[tenantScopePath] = {
      exports: { enforceTenantScope: (query, req) => ({ ...query, firmId: req.user?.firmId || 'f1' }) },
    };

    delete require.cache[controllerPath];
    const { globalSearch } = require('../src/controllers/search.controller');

    const res = {
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.data = payload; return this; },
    };

    // 2. Default limit (50) and DB sorting applied to all 4 queries
    limitCalls.length = 0;
    sortCalls.length = 0;
    await globalSearch({
      user: { xID: 'X1', firmId: 'f1', role: 'Admin', allowedCategories: [] },
      query: { q: '2026' },
    }, res);
    assert.strictEqual(res.data.success, true);
    assert.strictEqual(limitCalls.length, 4);
    assert.ok(limitCalls.every((n) => n === 50), 'default global search limit should be 50 on all 4 queries');
    assert.strictEqual(sortCalls.length, 4);
    assert.ok(relatedInList.length <= 50, 'related caseId $in list should be bounded to resultLimit');
    assert.ok(res.data.data.length <= 50, 'returned results should never exceed limit');

    // 3. Upper clamp (100) + synchronous text fallback still bounded
    limitCalls.length = 0;
    sortCalls.length = 0;
    await globalSearch({
      user: { xID: 'X1', firmId: 'f1', role: 'Admin', allowedCategories: [] },
      query: { q: 'fallback', limit: '999' },
    }, res);
    assert.strictEqual(res.data.success, true);
    assert.strictEqual(limitCalls.length, 4); // direct + regex fallback + attachment text + related
    assert.ok(limitCalls.every((n) => n === 100), 'excessive limit must clamp to 100');

    console.log('searchGlobalLimit.pure.test.js passed');
  } finally {
    for (const [key, val] of originals.entries()) {
      if (val) require.cache[key] = val;
      else delete require.cache[key];
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
