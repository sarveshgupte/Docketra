'use strict';

const { Queue } = require('bullmq');

const PRECEDENT_INDEX_QUEUE_NAME = 'precedent-index';
const PRECEDENT_INDEX_JOB_NAME = 'precedent-index-job';
const PRECEDENT_DELETE_JOB_NAME = 'precedent-delete-job';
const PRECEDENT_INDEX_JOB_OPTIONS = Object.freeze({
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 5000,
  },
  removeOnComplete: 50,
  removeOnFail: 100,
});

const redisUrl = process.env.REDIS_URL;
const precedentIndexQueue = redisUrl
  ? new Queue(PRECEDENT_INDEX_QUEUE_NAME, {
    connection: { url: redisUrl },
    defaultJobOptions: PRECEDENT_INDEX_JOB_OPTIONS,
  })
  : null;

async function enqueuePrecedentIndexJob(payload, options = {}) {
  if (!precedentIndexQueue) {
    return { queued: false, error: new Error('REDIS_UNAVAILABLE') };
  }

  const jobName = payload?.action === 'delete'
    ? PRECEDENT_DELETE_JOB_NAME
    : PRECEDENT_INDEX_JOB_NAME;

  try {
    const job = await precedentIndexQueue.add(jobName, payload, options);
    return { queued: true, jobId: job.id };
  } catch (error) {
    return { queued: false, error };
  }
}

module.exports = {
  precedentIndexQueue,
  enqueuePrecedentIndexJob,
  PRECEDENT_INDEX_QUEUE_NAME,
  PRECEDENT_INDEX_JOB_NAME,
  PRECEDENT_DELETE_JOB_NAME,
  PRECEDENT_INDEX_JOB_OPTIONS,
};
