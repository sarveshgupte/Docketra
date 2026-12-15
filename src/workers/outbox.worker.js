'use strict';

const { claimNextPending, markProcessed, markFailedAttempt, reclaimStaleLocks } = require('../services/outbox.service');
const { sendEmailNow } = require('../services/email.service');
const { setWorkerStatus } = require('../services/workerRegistry.service');
const log = require('../utils/log');

const OUTBOX_POLL_MS = Number(process.env.OUTBOX_POLL_MS || 2000);
let pollTimer = null;
let busy = false;

const processOutboxEntry = async (entry) => {
  if (!entry) return false;

  if (entry.type !== 'EMAIL') {
    throw new Error(`Unsupported outbox type: ${entry.type}`);
  }

  const mailOptions = entry?.payload?.mailOptions || {};
  await sendEmailNow(mailOptions);

  try {
    await markProcessed(entry._id);
  } catch (markErr) {
    // Retry once immediately before propagating so transient DB hiccups don't trigger duplicate email retries
    log.error('OUTBOX_MARK_PROCESSED_RETRY', {
      outboxId: entry._id?.toString?.(),
      error: markErr.message,
    });
    await markProcessed(entry._id);
  }

  log.info('OUTBOX_PROCESSED', {
    outboxId: entry._id?.toString?.(),
    type: entry.type,
    requestId: entry.requestId || null,
  });
  return true;
};

const pollOutbox = async () => {
  if (busy) return;
  busy = true;
  try {
    await reclaimStaleLocks();
    let hasWork = true;
    while (hasWork) {
      const entry = await claimNextPending();
      if (!entry) {
        hasWork = false;
        continue;
      }

      try {
        await processOutboxEntry(entry);
      } catch (error) {
        await markFailedAttempt(entry, error);
      }
    }
  } finally {
    busy = false;
  }
};

const stopOutboxWorker = () => {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  setWorkerStatus('outbox', 'stopped');
};

const startOutboxWorker = () => {
  if (pollTimer) return pollTimer;
  setWorkerStatus('outbox', 'starting');
  pollTimer = setInterval(() => {
    pollOutbox().catch((error) => {
      log.error('OUTBOX_WORKER_POLL_ERROR', { error: error.message });
    });
  }, OUTBOX_POLL_MS);
  if (typeof pollTimer.unref === 'function') {
    pollTimer.unref();
  }
  pollOutbox().catch(() => null);
  setWorkerStatus('outbox', 'running');
  return pollTimer;
};

if (process.env.OUTBOX_WORKER_AUTOSTART !== 'false') {
  startOutboxWorker();
}

module.exports = {
  startOutboxWorker,
  stopOutboxWorker,
  pollOutbox,
  processOutboxEntry,
};
