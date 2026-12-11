'use strict';

require('dotenv').config();

const { Worker, UnrecoverableError } = require('bullmq');
const connectDB = require('../config/database');
const log = require('../utils/log');
const {
  PRECEDENT_INDEX_QUEUE_NAME,
  PRECEDENT_INDEX_JOB_NAME,
  PRECEDENT_DELETE_JOB_NAME,
} = require('../queues/precedentIndex.queue');
const {
  processPrecedentIndexJob,
  processPrecedentDeleteJob,
} = require('../services/precedentSearch.service');
const { setWorkerStatus } = require('../services/workerRegistry.service');

const redisUrl = process.env.REDIS_URL;
let precedentIndexWorker = null;

async function handlePrecedentJob(job) {
  if (job.name === PRECEDENT_INDEX_JOB_NAME) {
    return processPrecedentIndexJob(job.data);
  }
  if (job.name === PRECEDENT_DELETE_JOB_NAME) {
    return processPrecedentDeleteJob(job.data);
  }
  throw new UnrecoverableError(`Unknown precedent index job type: ${job.name}`);
}

const startWorker = async () => {
  if (!redisUrl) {
    setWorkerStatus('precedentIndex', 'disabled');
    return null;
  }

  setWorkerStatus('precedentIndex', 'starting');
  await connectDB();

  precedentIndexWorker = new Worker(
    PRECEDENT_INDEX_QUEUE_NAME,
    handlePrecedentJob,
    {
      connection: { url: redisUrl },
      concurrency: 2,
    }
  );

  precedentIndexWorker.on('ready', () => {
    setWorkerStatus('precedentIndex', 'running');
  });

  precedentIndexWorker.on('completed', (job) => {
    log.info('[precedentIndexWorker] Job completed:', { jobId: job?.id, name: job?.name });
  });

  precedentIndexWorker.on('failed', (job, err) => {
    log.error('[precedentIndexWorker] Job failed:', {
      jobId: job?.id,
      name: job?.name,
      message: err?.message,
    });
  });

  precedentIndexWorker.on('error', (err) => {
    setWorkerStatus('precedentIndex', 'error');
    log.error('[precedentIndexWorker] Worker error:', err?.message);
  });

  log.info('[precedentIndexWorker] Worker started with concurrency=2');
  return precedentIndexWorker;
};

startWorker().catch((error) => {
  setWorkerStatus('precedentIndex', 'error');
  log.error('[precedentIndexWorker] Failed to start:', error);
});

module.exports = {
  precedentIndexWorker,
  handlePrecedentJob,
  startWorker,
};
