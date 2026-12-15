const Outbox = require('../models/Outbox.model');
const log = require('../utils/log');

const MAX_ATTEMPTS = Number(process.env.OUTBOX_MAX_ATTEMPTS || 8);
const BASE_BACKOFF_MS = Number(process.env.OUTBOX_BACKOFF_MS || 2000);
const LOCK_TIMEOUT_MS = Number(process.env.OUTBOX_LOCK_TIMEOUT_MS || 5 * 60 * 1000);

const buildBackoffDate = (attempts) => {
  const exponent = Math.max(0, attempts - 1);
  const delayMs = BASE_BACKOFF_MS * (2 ** exponent);
  return new Date(Date.now() + Math.min(delayMs, 15 * 60 * 1000));
};

const enqueueOutbox = async ({ type, payload, requestId = null, session = null }) => {
  const [entry] = await Outbox.create([
    {
      type,
      payload,
      requestId,
      status: 'pending',
      attempts: 0,
      lockedAt: null,
      nextAttemptAt: new Date(),
    },
  ], session ? { session } : undefined);

  log.info('OUTBOX_ENQUEUED', {
    outboxId: entry._id?.toString?.(),
    type: entry.type,
    requestId,
  });

  return entry;
};

const reclaimStaleLocks = async (now = new Date()) => {
  const staleBefore = new Date(now.getTime() - LOCK_TIMEOUT_MS);
  const staleFilter = {
    status: 'processing',
    $or: [
      { lockedAt: { $lte: staleBefore } },
      { lockedAt: null },
    ],
  };

  const exhaustedResult = await Outbox.updateMany(
    { ...staleFilter, attempts: { $gte: MAX_ATTEMPTS - 1 } },
    {
      $set: {
        status: 'failed',
        lockedAt: null,
        processedAt: now,
        errorMessage: 'Worker lock expired after max delivery attempts',
      },
      $inc: { attempts: 1 },
    },
  );

  const requeuedResult = await Outbox.updateMany(
    { ...staleFilter, attempts: { $lt: MAX_ATTEMPTS - 1 } },
    {
      $set: {
        status: 'pending',
        lockedAt: null,
        nextAttemptAt: now,
        errorMessage: 'Reclaimed after stale worker lock timeout',
      },
      $inc: { attempts: 1 },
    },
  );

  const recoveredCount = Number(requeuedResult?.modifiedCount || 0);
  const failedCount = Number(exhaustedResult?.modifiedCount || 0);
  if (recoveredCount > 0 || failedCount > 0) {
    log.warn('OUTBOX_STALE_LOCKS_RECLAIMED', { recoveredCount, failedCount });
  }
  return { recoveredCount, failedCount };
};

const claimNextPending = async () => {
  const now = new Date();
  return Outbox.findOneAndUpdate(
    {
      status: 'pending',
      nextAttemptAt: { $lte: now },
    },
    {
      $set: { status: 'processing', lockedAt: now },
    },
    {
      sort: { createdAt: 1 },
      new: true,
    },
  ).lean();
};

const markProcessed = async (entryId) => {
  await Outbox.updateOne(
    { _id: entryId, status: 'processing' },
    {
      $set: {
        status: 'processed',
        processedAt: new Date(),
        lockedAt: null,
        errorMessage: null,
      },
    },
  );
};

const markFailedAttempt = async (entry, error) => {
  const attempts = Number(entry?.attempts || 0) + 1;
  const exceeded = attempts >= MAX_ATTEMPTS;
  const nextAttemptAt = buildBackoffDate(attempts);

  await Outbox.updateOne(
    { _id: entry._id, status: 'processing' },
    {
      $set: {
        status: exceeded ? 'failed' : 'pending',
        lockedAt: null,
        errorMessage: error?.message || String(error),
        processedAt: exceeded ? new Date() : null,
        nextAttemptAt,
      },
      $inc: {
        attempts: 1,
      },
    },
  );

  log.warn('OUTBOX_FAILED', {
    outboxId: entry._id?.toString?.(),
    type: entry.type,
    attempts,
    willRetry: !exceeded,
    error: error?.message || String(error),
  });
};

module.exports = {
  enqueueOutbox,
  reclaimStaleLocks,
  claimNextPending,
  markProcessed,
  markFailedAttempt,
  LOCK_TIMEOUT_MS,
  MAX_ATTEMPTS,
};
