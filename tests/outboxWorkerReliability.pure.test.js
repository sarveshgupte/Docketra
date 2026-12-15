#!/usr/bin/env node
'use strict';

const assert = require('assert');
const Outbox = require('../src/models/Outbox.model');

const outboxServicePath = require.resolve('../src/services/outbox.service');
const outboxWorkerPath = require.resolve('../src/workers/outbox.worker');
const emailServicePath = require.resolve('../src/services/email.service');
const workerRegistryPath = require.resolve('../src/services/workerRegistry.service');

const originals = {
  outboxFindOneAndUpdate: Outbox.findOneAndUpdate,
  outboxUpdateOne: Outbox.updateOne,
  outboxUpdateMany: Outbox.updateMany,
  outboxService: require.cache[outboxServicePath],
  outboxWorker: require.cache[outboxWorkerPath],
  emailService: require.cache[emailServicePath],
  workerRegistry: require.cache[workerRegistryPath],
  autostart: process.env.OUTBOX_WORKER_AUTOSTART,
};

async function run() {
  try {
    // 1. Outbox schema validation: lockedAt exists and dead NOTIFICATION enum removed
    assert.ok(Outbox.schema.path('lockedAt'), 'Outbox schema must define lockedAt');
    const validDoc = new Outbox({ type: 'EMAIL', payload: { mailOptions: { to: 'a@b.com' } } });
    await validDoc.validate();
    const invalidDoc = new Outbox({ type: 'NOTIFICATION', payload: {} });
    await assert.rejects(() => invalidDoc.validate(), /is not a valid enum value/);

    const updateManyCalls = [];
    const findOneAndUpdateCalls = [];
    const updateOneCalls = [];

    Outbox.updateMany = async (filter, update) => {
      updateManyCalls.push({ filter, update });
      return { modifiedCount: 1 };
    };
    Outbox.findOneAndUpdate = (filter, update) => {
      findOneAndUpdateCalls.push({ filter, update });
      return { lean: async () => null };
    };
    Outbox.updateOne = async (filter, update) => {
      updateOneCalls.push({ filter, update });
      return { modifiedCount: 1 };
    };

    delete require.cache[outboxServicePath];
    const outboxService = require('../src/services/outbox.service');

    // 2. reclaimStaleLocks expires both stale lockedAt and legacy null lockedAt
    const now = new Date('2026-12-15T12:00:00.000Z');
    const reclaimed = await outboxService.reclaimStaleLocks(now);
    assert.strictEqual(reclaimed.failedCount, 1);
    assert.strictEqual(reclaimed.recoveredCount, 1);
    assert.strictEqual(updateManyCalls.length, 2);
    assert.strictEqual(updateManyCalls[0].filter.status, 'processing');
    assert.strictEqual(updateManyCalls[0].update.$set.status, 'failed');
    assert.strictEqual(updateManyCalls[1].update.$set.status, 'pending');
    assert.strictEqual(updateManyCalls[1].update.$set.lockedAt, null);
    assert.strictEqual(updateManyCalls[1].update.$inc.attempts, 1);

    // 3. claimNextPending stamps lockedAt and markProcessed / markFailedAttempt clear it
    await outboxService.claimNextPending();
    assert.strictEqual(findOneAndUpdateCalls[0].update.$set.status, 'processing');
    assert.ok(findOneAndUpdateCalls[0].update.$set.lockedAt instanceof Date);

    await outboxService.markProcessed('entry-1');
    assert.strictEqual(updateOneCalls[0].update.$set.status, 'processed');
    assert.strictEqual(updateOneCalls[0].update.$set.lockedAt, null);

    await outboxService.markFailedAttempt({ _id: 'entry-2', type: 'EMAIL', attempts: 0 }, new Error('SMTP fail'));
    assert.strictEqual(updateOneCalls[1].update.$set.status, 'pending');
    assert.strictEqual(updateOneCalls[1].update.$set.lockedAt, null);

    // 4. Worker pollOutbox reclaims stale locks, sends email once even on transient markProcessed failure, and rejects unsupported types
    process.env.OUTBOX_WORKER_AUTOSTART = 'false';
    let reclaimCalls = 0;
    let sendCalls = 0;
    let markProcessedAttempts = 0;
    const failedCalls = [];
    const entries = [
      { _id: 'o1', type: 'EMAIL', payload: { mailOptions: { to: 'client@example.com' } }, attempts: 0 },
      { _id: 'o2', type: 'NOTIFICATION', payload: {}, attempts: 0 },
    ];

    require.cache[outboxServicePath] = {
      exports: {
        reclaimStaleLocks: async () => { reclaimCalls += 1; },
        claimNextPending: async () => entries.shift() || null,
        markProcessed: async () => {
          markProcessedAttempts += 1;
          if (markProcessedAttempts === 1) throw new Error('Transient DB write glitch');
        },
        markFailedAttempt: async (entry, err) => failedCalls.push({ id: entry._id, message: err.message }),
      },
    };
    require.cache[emailServicePath] = {
      exports: { sendEmailNow: async () => { sendCalls += 1; } },
    };
    require.cache[workerRegistryPath] = {
      exports: { setWorkerStatus: () => {} },
    };

    delete require.cache[outboxWorkerPath];
    const worker = require('../src/workers/outbox.worker');
    await worker.pollOutbox();

    assert.strictEqual(reclaimCalls, 1, 'pollOutbox must sweep stale locks once per poll');
    assert.strictEqual(sendCalls, 1, 'email should be sent only once even if first markProcessed fails');
    assert.strictEqual(markProcessedAttempts, 2, 'worker retries markProcessed immediately after transient DB error');
    assert.strictEqual(failedCalls.length, 1);
    assert.strictEqual(failedCalls[0].id, 'o2');
    assert.ok(failedCalls[0].message.includes('Unsupported outbox type: NOTIFICATION'));

    console.log('outboxWorkerReliability.pure.test.js passed');
  } finally {
    Outbox.findOneAndUpdate = originals.outboxFindOneAndUpdate;
    Outbox.updateOne = originals.outboxUpdateOne;
    Outbox.updateMany = originals.outboxUpdateMany;
    if (originals.autostart === undefined) delete process.env.OUTBOX_WORKER_AUTOSTART;
    else process.env.OUTBOX_WORKER_AUTOSTART = originals.autostart;

    for (const [key, mod] of [
      [outboxServicePath, originals.outboxService],
      [outboxWorkerPath, originals.outboxWorker],
      [emailServicePath, originals.emailService],
      [workerRegistryPath, originals.workerRegistry],
    ]) {
      if (mod) require.cache[key] = mod;
      else delete require.cache[key];
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
