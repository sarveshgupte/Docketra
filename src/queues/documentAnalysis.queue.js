'use strict';

const { Queue } = require('bullmq');
const { createHash } = require('crypto');

const redisUrl = process.env.REDIS_URL;
const documentAnalysisQueue = redisUrl
  ? new Queue('documentAnalysisQueue', {
    connection: { url: redisUrl },
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 3000,
      },
      removeOnComplete: true,
      removeOnFail: 100,
    },
  })
  : null;

async function analyzeDocument(attachmentId, firmId) {
  if (!documentAnalysisQueue) {
    return { queued: false, error: new Error('REDIS_UNAVAILABLE') };
  }
  try {
    const job = await documentAnalysisQueue.add('ANALYZE_DOCUMENT', { attachmentId, firmId });
    return { queued: true, jobId: job.id };
  } catch (error) {
    return { queued: false, error };
  }
}

async function enqueueChecklistPreCheck({
  firmId,
  caseId,
  checklistItemId = null,
  caseFileId = null,
  driveFileId,
  mimeType,
}) {
  if (!documentAnalysisQueue || !driveFileId || !firmId || !caseId) {
    return { queued: false };
  }
  try {
    const jobId = createHash('sha256')
      .update(['PRECHECK', firmId, caseId, checklistItemId || caseFileId || '', driveFileId].join('::'))
      .digest('hex')
      .slice(0, 32);
    const job = await documentAnalysisQueue.add(
      'PRECHECK_CHECKLIST_DOCUMENT',
      { firmId, caseId, checklistItemId, caseFileId, driveFileId, mimeType },
      { jobId, attempts: 2, backoff: { type: 'exponential', delay: 5000 } }
    );
    return { queued: true, jobId: job.id };
  } catch (error) {
    return { queued: false, error };
  }
}

module.exports = {
  documentAnalysisQueue,
  analyzeDocument,
  enqueueChecklistPreCheck,
};
