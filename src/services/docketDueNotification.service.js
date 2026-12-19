const Case = require('../models/Case.model');
const Task = require('../models/Task');
const Team = require('../models/Team.model');
const User = require('../models/User.model');
const Notification = require('../models/Notification.model');
const Firm = require('../models/Firm.model');
const { createNotification, NotificationTypes } = require('./notification.service');
const { normalizeFirmSettings } = require('./adminController.service');
const log = require('../utils/log');

const DUE_SOON_WINDOW_HOURS = Number(process.env.DUE_SOON_WINDOW_HOURS || 24);
const TERMINAL_STATUSES = new Set(['RESOLVED', 'FILED', 'CANCELLED', 'TERMINATED', 'CLOSED', 'ARCHIVED']);
const CALENDAR_TAG = 'compliance-calendar';

function toDueDateKey(dueDate) {
  if (!dueDate) return '';
  const parsed = new Date(dueDate);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString();
}

function isDueSoon(dueDate, now) {
  const dueMs = new Date(dueDate).getTime();
  const nowMs = now.getTime();
  return dueMs > nowMs && dueMs <= (nowMs + (DUE_SOON_WINDOW_HOURS * 60 * 60 * 1000));
}

function isOverdue(dueDate, now) {
  return new Date(dueDate).getTime() <= now.getTime();
}

const makeNotificationKey = ({ firmId, userId, docketId, type, dueDateKey }) => (
  `${String(firmId)}|${String(userId)}|${String(docketId)}|${type}|${dueDateKey}`
);

async function processDocketDueNotifications({ now = new Date() } = {}) {
  const dueSoonCutoff = new Date(now.getTime() + (DUE_SOON_WINDOW_HOURS * 60 * 60 * 1000));
  const docketQuery = Case.find({
    dueDate: { $exists: true, $ne: null, $lte: dueSoonCutoff },
    status: { $nin: [...TERMINAL_STATUSES] },
    isDeleted: { $ne: true },
    isArchived: { $ne: true },
  });
  const dockets = typeof docketQuery.select === 'function'
    ? await docketQuery.select('caseId firmId dueDate status assignedToXID workbasketId').lean()
    : await docketQuery;

  let scanned = 0;
  let created = 0;

  const actionable = [];
  const workbasketFirmIds = new Set();
  const workbasketIds = new Map();

  for (const docket of dockets) {
    scanned += 1;
    const status = String(docket.status || '').toUpperCase();
    if (TERMINAL_STATUSES.has(status)) continue;

    const dueDateKey = toDueDateKey(docket.dueDate);
    if (!dueDateKey) continue;

    const type = isOverdue(docket.dueDate, now)
      ? NotificationTypes.DOCKET_OVERDUE
      : (isDueSoon(docket.dueDate, now) ? NotificationTypes.DOCKET_DUE_SOON : null);
    if (!type) continue;

    actionable.push({ docket, dueDateKey, type });

    if (!docket.assignedToXID && docket.workbasketId) {
      workbasketFirmIds.add(docket.firmId);
      workbasketIds.set(String(docket.workbasketId), docket.workbasketId);
    }
  }

  // Batch-load active workbaskets and their active firm-scoped members (2 queries total).
  const workbasketUsersMap = new Map();
  if (workbasketIds.size > 0) {
    const firmIdList = [...workbasketFirmIds];
    const wbIdStrings = [...workbasketIds.keys()];
    const wbIdValues = [...workbasketIds.values()];

    const activeTeams = await Team.find({
      _id: { $in: wbIdValues },
      firmId: { $in: firmIdList },
      isActive: true,
    }).select('_id firmId').lean();

    const activeTeamKeys = new Set(activeTeams.map((t) => `${String(t.firmId)}|${String(t._id)}`));
    const users = await User.find({
      firmId: { $in: firmIdList },
      status: { $ne: 'deleted' },
      isActive: true,
      $or: [
        { teamIds: { $in: wbIdStrings } },
        { teamId: { $in: wbIdStrings } },
      ],
    }).select('firmId xID teamIds teamId').lean();

    const wbIdSet = new Set(wbIdStrings);
    for (const user of users) {
      const xid = String(user.xID || '').toUpperCase().trim();
      if (!xid) continue;

      const userFirmId = String(user.firmId);
      const userTeams = new Set();
      if (Array.isArray(user.teamIds)) {
        for (const tid of user.teamIds) {
          const idStr = String(tid);
          if (wbIdSet.has(idStr)) userTeams.add(idStr);
        }
      }
      if (user.teamId !== undefined && user.teamId !== null) {
        const idStr = String(user.teamId);
        if (wbIdSet.has(idStr)) userTeams.add(idStr);
      }

      for (const wbId of userTeams) {
        const key = `${userFirmId}|${wbId}`;
        if (!activeTeamKeys.has(key)) continue;
        if (!workbasketUsersMap.has(key)) workbasketUsersMap.set(key, new Set());
        workbasketUsersMap.get(key).add(xid);
      }
    }
  }

  // Resolve recipient candidates per docket.
  const candidates = [];
  const pendingFirmIds = new Set();
  const pendingDocketIds = new Set();
  const pendingDueDateKeys = new Set();

  for (const { docket, dueDateKey, type } of actionable) {
    let recipients = [];
    if (docket.assignedToXID) {
      const xid = String(docket.assignedToXID).toUpperCase().trim();
      if (xid) recipients = [xid];
    } else if (docket.workbasketId) {
      const members = workbasketUsersMap.get(`${String(docket.firmId)}|${String(docket.workbasketId)}`);
      if (members) recipients = [...members];
    }
    if (!recipients.length) continue;

    pendingFirmIds.add(docket.firmId);
    pendingDocketIds.add(docket.caseId);
    pendingDueDateKeys.add(dueDateKey);

    for (const userId of recipients) {
      candidates.push({ docket, userId, type, dueDateKey });
    }
  }

  if (!candidates.length) {
    return { scanned, created: 0 };
  }

  // Batch-load existing due notifications (1 query total).
  const existingNotifications = await Notification.find({
    firmId: { $in: [...pendingFirmIds] },
    docketId: { $in: [...pendingDocketIds] },
    type: { $in: [NotificationTypes.DOCKET_OVERDUE, NotificationTypes.DOCKET_DUE_SOON] },
    'metadata.dueDateKey': { $in: [...pendingDueDateKeys] },
  }).select('firmId userId docketId type metadata.dueDateKey').lean();

  const existingKeys = new Set(
    existingNotifications.map((n) => makeNotificationKey({
      firmId: n.firmId,
      userId: n.userId,
      docketId: n.docketId,
      type: n.type,
      dueDateKey: n.metadata?.dueDateKey,
    }))
  );

  for (const { docket, userId, type, dueDateKey } of candidates) {
    const key = makeNotificationKey({
      firmId: docket.firmId,
      userId,
      docketId: docket.caseId,
      type,
      dueDateKey,
    });
    if (existingKeys.has(key)) continue;

    try {
      const createdNotification = await createNotification({
        firmId: docket.firmId,
        recipientXID: userId,
        type,
        docketId: docket.caseId,
        metadata: { dueDate: docket.dueDate, dueDateKey },
        title: type === NotificationTypes.DOCKET_DUE_SOON ? 'Docket due soon' : 'Docket overdue',
        message: type === NotificationTypes.DOCKET_DUE_SOON
          ? `Docket ${docket.caseId} is due soon.`
          : `Docket ${docket.caseId} is overdue.`,
        group: false,
      });
      if (createdNotification) {
        created += 1;
        existingKeys.add(key);
      }
    } catch (error) {
      log.warn('DOCKET_DUE_NOTIFICATION_CREATE_FAILED', { docketId: docket.caseId, userId, error: error?.message });
    }
  }

  return { scanned, created };
}

function addDays(date, days) {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + Number(days || 0));
  return next;
}

async function processFirmCalendarReminders({ now = new Date() } = {}) {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  const maxEnd = addDays(start, 30);
  maxEnd.setUTCHours(23, 59, 59, 999);

  const entries = await Task.find({
    tags: CALENDAR_TAG,
    dueDate: { $gte: start, $lte: maxEnd },
    isDeleted: { $ne: true },
    status: { $ne: 'cancelled' },
  }).select('_id firmId title description dueDate calendarEntryType reminderDaysBefore').lean();

  let scanned = 0;
  let created = 0;

  // ⚡ Bolt: Optimize firm calendar reminders notification loop
  // 💡 What: Pre-fetch firms and users for valid entries instead of querying Firm and User per entry loop.
  // 🎯 Why: Replaces O(N) database queries with O(1) batched queries, mitigating network latency overhead.
  // 📊 Impact: Substantially reduces DB round-trips from 2N to 2 queries for fetching firms and users.
  const firmIds = [...new Set(entries.map((e) => String(e.firmId)))];
  const firms = await Firm.find({ _id: { $in: firmIds } }).select('_id settings.firm').lean();
  const firmMap = new Map(firms.map((f) => [String(f._id), f]));

  const validEntries = [];
  const validFirmIds = new Set();

  for (const entry of entries) {
    scanned += 1;
    const firm = firmMap.get(String(entry.firmId));
    const firmSettings = normalizeFirmSettings(firm?.settings?.firm || {});
    const leadDays = Number.isFinite(Number(entry.reminderDaysBefore))
      ? Number(entry.reminderDaysBefore)
      : Number(firmSettings.calendarReminderLeadDays || 0);
    const reminderDate = addDays(new Date(entry.dueDate), -leadDays);
    reminderDate.setUTCHours(0, 0, 0, 0);
    if (reminderDate.getTime() === start.getTime()) {
      validEntries.push(entry);
      validFirmIds.add(String(entry.firmId));
    }
  }

  const usersByFirm = new Map();
  if (validFirmIds.size > 0) {
    const users = await User.find({ firmId: { $in: [...validFirmIds] }, status: { $ne: 'deleted' }, isActive: true }).select('firmId xID').lean();
    for (const user of users) {
      const fId = String(user.firmId);
      if (!usersByFirm.has(fId)) usersByFirm.set(fId, []);
      usersByFirm.get(fId).push(user);
    }
  }

  for (const entry of validEntries) {
    const firmUsers = usersByFirm.get(String(entry.firmId)) || [];
    const leadDays = Number.isFinite(Number(entry.reminderDaysBefore))
      ? Number(entry.reminderDaysBefore)
      : Number(normalizeFirmSettings(firmMap.get(String(entry.firmId))?.settings?.firm || {}).calendarReminderLeadDays || 0);
    const dueDateKey = toDueDateKey(entry.dueDate);
    const calendarEntryId = String(entry._id);

    for (const user of firmUsers) {
      const recipientXID = String(user.xID || '').toUpperCase().trim();
      if (!recipientXID) continue;
      const existing = await Notification.findOne({
        firmId: entry.firmId,
        userId: recipientXID,
        type: NotificationTypes.FIRM_CALENDAR_REMINDER,
        'metadata.calendarEntryId': calendarEntryId,
        'metadata.dueDateKey': dueDateKey,
      }).select('_id').lean();
      if (existing) continue;

      const notification = await createNotification({
        firmId: entry.firmId,
        recipientXID,
        type: NotificationTypes.FIRM_CALENDAR_REMINDER,
        title: entry.calendarEntryType === 'birthday' ? 'Birthday reminder' : 'Important date reminder',
        message: `${entry.title} is on ${dueDateKey.slice(0, 10)}.`,
        metadata: {
          calendarEntryId,
          calendarEntryType: entry.calendarEntryType || 'important_date',
          dueDate: entry.dueDate,
          dueDateKey,
          reminderDaysBefore: leadDays,
        },
        group: false,
      });
      if (notification) created += 1;
    }
  }

  return { scanned, created };
}

module.exports = { processDocketDueNotifications, processFirmCalendarReminders, DUE_SOON_WINDOW_HOURS };
