const { reopenDuePending, processExpiredPendedDockets } = require('./docketWorkflow.service');
const { withLock } = require('./redisLock.service');
const log = require('../utils/log');

/**
 * Pending Case Auto-Reopen Scheduler
 * 
 * Periodically checks for pended cases where pendingUntil has passed
 * and automatically reopens them.
 * 
 * This service should be called by a cron job or scheduler.
 * For example, run every hour or every 15 minutes depending on requirements.
 * 
 * PR: Case Lifecycle & Dashboard Logic
 */

/**
 * Run the auto-reopen job
 * 
 * Finds all PENDED cases where pendingUntil <= now and reopens them.
 * Logs results for monitoring.
 * 
 * @returns {Promise<object>} Results with count of reopened cases
 */
const runAutoReopenJob = async () => {
  try {
    log.info('[AutoReopen] Starting auto-reopen job...');
    
    const result = await reopenDuePending();
    const expiredSessionsResult = await processExpiredPendedDockets().catch(err => {
      log.error('[AutoReopen] Error processing expired pended upload sessions:', err);
      return { processedCount: 0 };
    });
    
    if (result.count > 0 || (expiredSessionsResult && expiredSessionsResult.processedCount > 0)) {
      log.info(`[AutoReopen] Successfully reopened ${result.count} case(s), ${expiredSessionsResult?.processedCount || 0} upload session(s)`);
      if (result.docketIds.length > 0) {
        log.info(`[AutoReopen] Case IDs: ${result.docketIds.join(', ')}`);
      }
    } else {
      log.info('[AutoReopen] No cases to reopen');
    }
    
    return { ...result, expiredSessionsProcessed: expiredSessionsResult?.processedCount || 0 };
  } catch (error) {
    log.error('[AutoReopen] Error running auto-reopen job:', error);
    throw error;
  }
};

/**
 * Start the scheduler in worker processes (disabled in API runtime).
 * 
 * Runs the auto-reopen job at specified intervals without overlapping ticks.
 * 
 * @param {number} intervalMinutes - Interval in minutes (default: 15)
 */
const startScheduler = (intervalMinutes = 15) => {
  log.info(`[AutoReopen] Scheduler started (runs every ${intervalMinutes} minutes)`);
  let isRunning = false;

  const runSafely = async (label) => {
    if (isRunning) return;
    isRunning = true;
    try {
      const lockResult = await withLock(
        { key: 'scheduler:auto_reopen', ttlSeconds: Math.max(60, intervalMinutes * 60) },
        runAutoReopenJob
      );
      if (lockResult.skipped) {
        log.info(`[AutoReopen] ${label} skipped (lock held by another instance)`);
      }
    } catch (error) {
      log.error(`[AutoReopen] ${label} failed:`, error);
    } finally {
      isRunning = false;
    }
  };

  runSafely('Initial run');

  const intervalMs = intervalMinutes * 60 * 1000;
  const timer = setInterval(() => runSafely('Scheduled run'), intervalMs);
  if (timer && typeof timer.unref === 'function') {
    timer.unref();
  }
  return timer;
};

module.exports = {
  runAutoReopenJob,
  startScheduler,
};
