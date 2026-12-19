'use strict';

const { DateTime } = require('luxon');
const { runDailyAggregationJob } = require('../services/tenantCaseMetrics.service');
const { withLock } = require('../services/redisLock.service');
const log = require('../utils/log');

const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SCHEDULE_ZONE = 'Asia/Kolkata';
const SCHEDULE_HOUR = 0;
const SCHEDULE_MINUTE = 30;

let startupTimer = null;
let intervalTimer = null;

const getMsUntilNextRun = (now = DateTime.now().setZone(SCHEDULE_ZONE)) => {
  const istNow = now.setZone(SCHEDULE_ZONE);
  let next = istNow.set({ hour: SCHEDULE_HOUR, minute: SCHEDULE_MINUTE, second: 0, millisecond: 0 });
  if (next <= istNow) {
    next = next.plus({ days: 1 });
  }
  return next.diff(istNow).as('milliseconds');
};

const runSafely = async () => {
  try {
    const lockResult = await withLock(
      { key: 'scheduler:tenant_case_metrics', ttlSeconds: 3600 },
      runDailyAggregationJob
    );
    if (lockResult.skipped) {
      log.info('[TenantCaseMetricsWorker] Aggregation run skipped (lock held by another instance)');
      return;
    }
    log.info('[TenantCaseMetricsWorker] Daily summary aggregation completed');
  } catch (error) {
    log.error('[TenantCaseMetricsWorker] Aggregation run failed (non-fatal)', {
      message: error.message,
    });
  }
};

const stopWorker = () => {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
};

const startWorker = () => {
  if (startupTimer || intervalTimer) return;
  const initialDelay = getMsUntilNextRun();
  startupTimer = setTimeout(() => {
    startupTimer = null;
    runSafely();
    intervalTimer = setInterval(runSafely, DAILY_INTERVAL_MS);
    intervalTimer.unref?.();
  }, initialDelay);
  startupTimer.unref?.();
};

module.exports = {
  startWorker,
  stopWorker,
  getMsUntilNextRun,
  runSafely,
  SCHEDULE_ZONE,
};
