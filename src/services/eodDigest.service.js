'use strict';

const mongoose = require('mongoose');
const Firm = require('../models/Firm.model');
const User = require('../models/User.model');
const Case = require('../models/Case.model');
const CaseHistory = require('../models/CaseHistory.model');
const DocketAudit = require('../models/DocketAudit.model');
const { DocketActivity } = require('../models/DocketActivity.model');
const AuditLog = require('../models/AuditLog.model');
const EodDigest = require('../models/EodDigest.model');
const emailService = require('./email.service');
const { withLock } = require('./redisLock.service');
const { runFirmGeminiTask } = require('./ai/geminiTask.service');
const { normalizeRole } = require('../utils/role.utils');
const {
  normalizeId,
  isUserActiveForReporting,
  getDirectReportsForManager,
} = require('../utils/hierarchy.utils');
const { escapeHtml } = require('../utils/html.utils');
const log = require('../utils/log');

const IST_OFFSET_MS = 330 * 60 * 1000;
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
const SCHEDULER_CHECK_INTERVAL_MS = 5 * 60 * 1000;

const ZERO_ACTIVITY_STATUS_TEXT = 'No docket updates logged today';

const TERMINAL_CASE_STATUSES = new Set([
  'RESOLVED', 'FILED', 'CLOSED', 'ARCHIVED', 'CANCELLED', 'TERMINATED', 'Filed', 'Archived', 'Closed',
]);

const CHECKER_REVIEW_STATUSES = new Set([
  'QC_PENDING', 'QC_WB', 'QC_ASSIGNED', 'UNDER_REVIEW', 'SUBMITTED', 'Reviewed',
]);

const MOVEMENT_ACTIONS = new Set([
  'STATE_CHANGED', 'STATUS_CHANGED', 'WORKBASKET_CHANGED', 'ASSIGNED',
  'DOCKET_CREATED', 'QC_ACTION', 'CREATED', 'STATUSCHANGED', 'ASSIGNED_USER',
]);

const EOD_NARRATIVE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    executiveSummary: { type: 'STRING' },
    attentionHighlights: { type: 'ARRAY', items: { type: 'STRING' } },
    userSummaries: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          userId: { type: 'STRING' },
          readableSummary: { type: 'STRING' },
        },
        required: ['userId', 'readableSummary'],
      },
    },
  },
  required: ['executiveSummary', 'attentionHighlights', 'userSummaries'],
};

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Compute IST (Asia/Kolkata, fixed UTC+05:30) date key and day window independent of host TZ.
 */
function getIstWindow(now = new Date()) {
  const safeNow = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const istShifted = new Date(safeNow.getTime() + IST_OFFSET_MS);
  const year = istShifted.getUTCFullYear();
  const month = istShifted.getUTCMonth() + 1;
  const day = istShifted.getUTCDate();
  const dayOfWeek = istShifted.getUTCDay(); // 0 = Sun, 6 = Sat
  const dateKey = `${year}-${pad2(month)}-${pad2(day)}`;
  const currentHHmm = `${pad2(istShifted.getUTCHours())}:${pad2(istShifted.getUTCMinutes())}`;
  const startOfIstDayUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - IST_OFFSET_MS;

  return {
    dateKey,
    dayOfWeek,
    isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
    currentHHmm,
    windowStartUtc: new Date(startOfIstDayUtcMs),
    windowEndUtc: safeNow,
  };
}

function buildUserDisplayLabel(user) {
  return String(user?.name || user?.xID || user?.email || 'Team Member').trim();
}

function buildFirmIdCandidates(firmId) {
  const str = String(firmId || '').trim();
  const candidates = [str];
  if (mongoose.Types.ObjectId.isValid(str)) {
    candidates.push(new mongoose.Types.ObjectId(str));
  }
  return candidates;
}

function resolveDocketDueDate(docket = {}) {
  const candidates = [docket.internal_due_date, docket.statutory_due_date, docket.dueDate, docket.slaDueAt];
  for (const val of candidates) {
    if (!val) continue;
    const parsed = new Date(val);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

function isAwaitingCheckerReview(docket = {}) {
  const status = String(docket.status || '').trim();
  if (CHECKER_REVIEW_STATUSES.has(status) || CHECKER_REVIEW_STATUSES.has(status.toUpperCase())) {
    return true;
  }
  if (String(docket.state || '').toUpperCase() === 'IN_QC') return true;
  if (String(docket.qcStatus || '').toUpperCase() === 'REQUESTED') return true;
  if (String(docket.approval_stage?.status || '').toLowerCase() === 'pending') return true;
  return false;
}

function normalizeAuditEvent({ docketId, actorId, action, description, fromState, toState, qcOutcome, timestamp }) {
  const upperActor = String(actorId || '').trim().toUpperCase();
  const upperAction = String(action || 'UPDATED').trim().toUpperCase().replace(/\s+/g, '_');
  const docketKey = String(docketId || '').trim();
  const secondBucket = timestamp ? Math.floor(new Date(timestamp).getTime() / 2000) : 0;

  return {
    dedupeKey: `${upperActor}|${docketKey}|${upperAction}|${secondBucket}`,
    actorXID: upperActor,
    docketId: docketKey,
    action: upperAction,
    fromState: fromState || null,
    toState: toState || null,
    qcOutcome: qcOutcome || null,
    description: String(description || '').trim(),
    timestamp: timestamp ? new Date(timestamp) : new Date(),
  };
}

/**
 * Deterministic fallback narrative built exclusively from MongoDB metrics and grouped user events.
 */
function buildDeterministicNarrative({ metrics, activeUsers, attentionItems }) {
  const { activeTeamMembers, totalTeamMembers, docketsMoved, awaitingCheckerReview } = metrics;
  const executiveSummary = activeTeamMembers === 0
    ? `0 of ${totalTeamMembers} team members logged docket activity today. ${awaitingCheckerReview} docket(s) are currently awaiting checker review.`
    : `${activeTeamMembers} of ${totalTeamMembers} active team members logged ${metrics.totalActivityEvents} docket update(s) affecting ${docketsMoved} docket move(s) today. ${awaitingCheckerReview} docket(s) await checker review, with ${metrics.dueWithin3DaysCount} due within 3 days and ${metrics.returnedMultipleTimesCount} returned multiple times.`;

  const attentionHighlights = attentionItems.slice(0, 6).map((item) => (
    `${item.caseNumber || item.caseId}: ${item.reason}${item.assigneeXID ? ` (${item.assigneeXID})` : ''}`
  ));

  const userSummaries = activeUsers.map((entry) => {
    const sampleHighlight = entry.highlights[0] ? ` Key action: ${entry.highlights[0]}.` : '';
    return {
      userId: entry.userId,
      readableSummary: `Logged ${entry.eventsCount} update(s) across ${entry.docketsMoved} docket movement(s).${sampleHighlight}`,
    };
  });

  return {
    narrative: { executiveSummary, attentionHighlights, userSummaries },
    narrativeSource: 'fallback',
  };
}

/**
 * Optional Gemini narrative layer using runFirmGeminiTask with safe deterministic fallback.
 */
async function buildDigestNarrative({
  firmId,
  metrics,
  activeUsers,
  attentionItems,
  dateKey,
  runGeminiTask = runFirmGeminiTask,
}) {
  const fallback = buildDeterministicNarrative({ metrics, activeUsers, attentionItems });

  if (!activeUsers.length || metrics.totalActivityEvents === 0) {
    return fallback;
  }

  const compactPayload = {
    dateKey,
    metrics,
    attentionItems: attentionItems.slice(0, 12).map((item) => ({
      docket: item.caseNumber || item.caseId,
      title: String(item.title || '').slice(0, 80),
      reason: item.reason,
      assigneeXID: item.assigneeXID,
    })),
    activeUsers: activeUsers.map((u) => ({
      userId: u.userId,
      name: u.name,
      xID: u.xID,
      eventsCount: u.eventsCount,
      docketsMoved: u.docketsMoved,
      highlights: u.highlights.slice(0, 5),
    })),
  };

  const systemInstruction = [
    'You write concise daily end-of-day operational summaries for Indian CA/CS/Legal firm managers.',
    'Use ONLY the exact metrics, docket identifiers, and events in the provided JSON.',
    'Do not alter any numbers, invent dockets, or include zero-activity team members.',
    'executiveSummary: 2-3 crisp sentences.',
    'attentionHighlights: concise priority bullet strings.',
    'userSummaries: 1-2 natural sentences per active userId describing what they moved/worked on today.',
  ].join(' ');

  const aiResult = await runGeminiTask({
    firmId,
    feature: 'eod_digest',
    prompt: JSON.stringify(compactPayload),
    systemInstruction,
    responseSchema: EOD_NARRATIVE_SCHEMA,
    temperature: 0.2,
    maxOutputTokens: 1200,
  });

  const data = aiResult?.ok ? aiResult.data : null;
  if (!data || typeof data.executiveSummary !== 'string' || !data.executiveSummary.trim()) {
    return fallback;
  }

  const validActiveIds = new Set(activeUsers.map((u) => String(u.userId)));
  const fallbackSummaryById = new Map(fallback.narrative.userSummaries.map((item) => [String(item.userId), item.readableSummary]));
  const aiSummaryById = new Map();

  for (const item of Array.isArray(data.userSummaries) ? data.userSummaries : []) {
    const uid = String(item?.userId || '').trim();
    const text = String(item?.readableSummary || '').trim();
    if (uid && text && validActiveIds.has(uid)) {
      aiSummaryById.set(uid, text);
    }
  }

  return {
    narrative: {
      executiveSummary: String(data.executiveSummary).trim(),
      attentionHighlights: Array.isArray(data.attentionHighlights)
        ? data.attentionHighlights.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 8)
        : fallback.narrative.attentionHighlights,
      userSummaries: activeUsers.map((u) => ({
        userId: String(u.userId),
        readableSummary: aiSummaryById.get(String(u.userId)) || fallbackSummaryById.get(String(u.userId)) || '',
      })),
    },
    narrativeSource: 'gemini',
  };
}

function formatDigestForWhatsapp(digest, firmName = 'DocketsHQ') {
  const metrics = digest?.metrics || {};
  const lines = [
    `*${firmName} — EOD Digest (${digest?.dateKey || ''})*`,
    digest?.scope === 'FIRM' ? '_Scope: Entire Firm_' : '_Scope: Direct Reports_',
    '',
    `*Team Active:* ${metrics.activeTeamMembers ?? 0}/${metrics.totalTeamMembers ?? 0}`,
    `*Dockets Moved:* ${metrics.docketsMoved ?? 0} (${metrics.totalActivityEvents ?? 0} updates)`,
    `*Awaiting Checker:* ${metrics.awaitingCheckerReview ?? 0}`,
    `*Due <= 3 Days:* ${metrics.dueWithin3DaysCount ?? 0} | *Returned 2+x:* ${metrics.returnedMultipleTimesCount ?? 0}`,
  ];

  if (digest?.narrative?.executiveSummary) {
    lines.push('', `*Summary*`, digest.narrative.executiveSummary);
  }

  const highlights = digest?.narrative?.attentionHighlights || [];
  if (highlights.length > 0) {
    lines.push('', '*Needs Attention*');
    highlights.slice(0, 6).forEach((item) => lines.push(`- ${item}`));
  }

  const activeUsers = digest?.activeUsers || [];
  if (activeUsers.length > 0) {
    lines.push('', '*Team Activity*');
    activeUsers.forEach((user) => {
      lines.push(`*${user.name}* (${user.xID || 'Staff'}): ${user.readableSummary || `${user.eventsCount} updates`}`);
    });
  }

  const zeroUsers = digest?.zeroActivityUsers || [];
  if (zeroUsers.length > 0) {
    lines.push('', `*No Docket Updates Logged Today (${zeroUsers.length})*: ${zeroUsers.map((u) => u.name).join(', ')}`);
  }

  return lines.join('\n');
}

function buildDigestEmailHtml(digest, { firmName = 'Your Practice', managerName = 'Manager' } = {}) {
  const m = digest.metrics || {};
  const highlights = digest.narrative?.attentionHighlights || [];
  const activeUsers = digest.activeUsers || [];
  const zeroUsers = digest.zeroActivityUsers || [];

  const metricsHtml = `
    <table style="width:100%; border-collapse:collapse; margin:16px 0;">
      <tr>
        <td style="padding:10px; border:1px solid #e2e8f0; background:#f8fafc;"><strong>Active Team</strong><br/>${m.activeTeamMembers} / ${m.totalTeamMembers}</td>
        <td style="padding:10px; border:1px solid #e2e8f0; background:#f8fafc;"><strong>Dockets Moved</strong><br/>${m.docketsMoved} (${m.totalActivityEvents} updates)</td>
        <td style="padding:10px; border:1px solid #e2e8f0; background:#f8fafc;"><strong>Awaiting Checker</strong><br/>${m.awaitingCheckerReview}</td>
        <td style="padding:10px; border:1px solid #e2e8f0; background:#f8fafc;"><strong>Flagged / Due &le; 3d</strong><br/>${m.returnedMultipleTimesCount} returned &bull; ${m.dueWithin3DaysCount} due</td>
      </tr>
    </table>
  `;

  const attentionHtml = highlights.length > 0
    ? `<h3 style="color:#92400e; margin:20px 0 8px;">Needs Your Attention</h3><ul style="padding-left:18px; color:#334155;">${highlights.map((h) => `<li style="margin-bottom:4px;">${escapeHtml(h)}</li>`).join('')}</ul>`
    : '<p style="color:#64748b; font-size:13px;">No urgent returns or 3-day deadlines flagged today.</p>';

  const activeHtml = activeUsers.length > 0
    ? `<h3 style="color:#0f172a; margin:20px 0 8px;">Team Updates</h3><ul style="padding-left:18px; color:#334155;">${activeUsers.map((u) => `<li style="margin-bottom:6px;"><strong>${escapeHtml(u.name)}</strong> (${escapeHtml(u.xID || 'Staff')}): ${escapeHtml(u.readableSummary || `${u.eventsCount} updates`)}</li>`).join('')}</ul>`
    : '<p style="color:#64748b; font-size:13px;">No team docket updates were logged today.</p>';

  const zeroHtml = zeroUsers.length > 0
    ? `<p style="font-size:13px; color:#64748b; margin-top:16px;"><strong>${ZERO_ACTIVITY_STATUS_TEXT}:</strong> ${zeroUsers.map((u) => escapeHtml(u.name)).join(', ')}</p>`
    : '';

  return `
    <div style="font-family: Arial, sans-serif; max-width: 680px; margin: 0 auto; color: #1e293b; line-height: 1.55;">
      <div style="border-bottom: 2px solid #e2e8f0; padding-bottom: 12px; margin-bottom: 16px;">
        <h2 style="margin:0; color:#0f172a;">End-of-Day Manager Digest</h2>
        <p style="margin:4px 0 0; color:#64748b; font-size:13px;">${escapeHtml(firmName)} &bull; ${escapeHtml(digest.dateKey)} IST</p>
      </div>
      <p>Hello ${escapeHtml(managerName)},</p>
      <div style="background:#f8fafc; border-left:3px solid #2563eb; padding:12px 14px; margin:12px 0; color:#1e293b;">
        ${escapeHtml(digest.narrative?.executiveSummary || '')}
      </div>
      ${metricsHtml}
      ${attentionHtml}
      ${activeHtml}
      ${zeroHtml}
      <p style="margin-top:24px; font-size:12px; color:#94a3b8;">Sent by DocketsHQ EOD Manager Digest</p>
    </div>
  `;
}

async function aggregateEodMetricsForTeam({
  firmId,
  reportUsers,
  allFirmScope = false,
  windowStartUtc,
  windowEndUtc,
}) {
  const firmIdStr = String(firmId);
  const firmIdCandidates = buildFirmIdCandidates(firmId);
  const activeReports = reportUsers.filter((u) => isUserActiveForReporting(u));
  const memberById = new Map();
  const memberByXid = new Map();

  for (const member of activeReports) {
    const uid = normalizeId(member._id || member.id);
    const xid = String(member.xID || '').trim().toUpperCase();
    if (uid) memberById.set(uid, member);
    if (xid) memberByXid.set(xid, member);
  }

  const memberXids = [...memberByXid.keys()];
  const memberIdentifiers = [...new Set([
    ...memberXids,
    ...activeReports.map((m) => String(m.email || '').trim().toLowerCase()).filter(Boolean),
  ])];

  const [docketAudits, caseHistories, docketActivities, auditLogs, openCases] = memberXids.length === 0
    ? [[], [], [], [], []]
    : await Promise.all([
      DocketAudit.find({
        firmId: firmIdStr,
        createdAt: { $gte: windowStartUtc, $lte: windowEndUtc },
        event: { $ne: 'CASE_HISTORY' },
        $or: [{ actorId: { $in: memberXids } }, { userId: { $in: memberXids } }],
      })
        .select('docketId event action actorId userId fromState toState qcOutcome metadata createdAt')
        .sort({ createdAt: -1 })
        .lean()
        .catch(() => []),
      CaseHistory.find({
        firmId: firmIdStr,
        createdAt: { $gte: windowStartUtc, $lte: windowEndUtc },
        performedByXID: { $in: memberXids },
      })
        .select('caseId actionType actionLabel description performedByXID createdAt')
        .sort({ createdAt: -1 })
        .lean()
        .catch(() => []),
      DocketActivity.find({
        firmId: { $in: firmIdCandidates },
        createdAt: { $gte: windowStartUtc, $lte: windowEndUtc },
        performedByXID: { $in: memberXids },
      })
        .select('docketId type description metadata performedByXID createdAt')
        .sort({ createdAt: -1 })
        .lean()
        .catch(() => []),
      AuditLog.find({
        tenantId: firmIdStr,
        createdAt: { $gte: windowStartUtc, $lte: windowEndUtc },
        performedBy: { $in: memberIdentifiers },
      })
        .select('entityType entityId action performedBy metadata createdAt')
        .sort({ createdAt: -1 })
        .lean()
        .catch(() => []),
      Case.find({
        firmId: { $in: firmIdCandidates },
        isDeleted: { $ne: true },
        isArchived: { $ne: true },
        status: { $nin: [...TERMINAL_CASE_STATUSES] },
        ...(allFirmScope ? {} : {
          $or: [
            { assignedToXID: { $in: memberXids } },
            { qcSubmittedByXID: { $in: memberXids } },
            { 'qc.originalAssigneeXID': { $in: memberXids } },
            { 'qc.requestedBy': { $in: memberXids } },
          ],
        }),
      })
        .select('caseId caseNumber title status state qcStatus qc approval_stage dueDate slaDueAt internal_due_date statutory_due_date assignedToXID')
        .lean()
        .catch(() => []),
    ]);

  // Lookup caseIds for DocketActivity ObjectIds where needed
  const docketObjectIds = docketActivities
    .map((act) => act.docketId)
    .filter((id) => id && mongoose.Types.ObjectId.isValid(String(id)));
  const docketCaseNumberMap = new Map();
  if (docketObjectIds.length > 0) {
    const matchingCases = await Case.find({ _id: { $in: docketObjectIds }, firmId: { $in: firmIdCandidates } })
      .select('_id caseId caseNumber title')
      .lean()
      .catch(() => []);
    for (const c of matchingCases) {
      docketCaseNumberMap.set(String(c._id), c.caseNumber || c.caseId || String(c._id));
    }
  }

  const eventsByUserId = new Map();
  const seenEventKeys = new Set();

  const recordNormalizedEvent = (member, evt) => {
    if (!member) return;
    const uid = normalizeId(member._id || member.id);
    if (!uid) return;
    if (seenEventKeys.has(evt.dedupeKey)) return;
    seenEventKeys.add(evt.dedupeKey);
    if (!eventsByUserId.has(uid)) {
      eventsByUserId.set(uid, []);
    }
    eventsByUserId.get(uid).push(evt);
  };

  for (const audit of docketAudits) {
    const xid = String(audit.actorId || audit.userId || '').trim().toUpperCase();
    const member = memberByXid.get(xid);
    if (!member) continue;
    const actionLabel = audit.metadata?.actionType || audit.action || audit.event || 'UPDATED';
    const desc = audit.metadata?.actionLabel
      || (audit.fromState && audit.toState ? `${audit.docketId}: ${audit.fromState} -> ${audit.toState}` : `${audit.docketId}: ${actionLabel}`);
    recordNormalizedEvent(member, normalizeAuditEvent({
      docketId: audit.docketId,
      actorId: xid,
      action: actionLabel,
      description: desc,
      fromState: audit.fromState,
      toState: audit.toState,
      qcOutcome: audit.qcOutcome,
      timestamp: audit.createdAt,
    }));
  }

  for (const ch of caseHistories) {
    const xid = String(ch.performedByXID || '').trim().toUpperCase();
    const member = memberByXid.get(xid);
    if (!member) continue;
    recordNormalizedEvent(member, normalizeAuditEvent({
      docketId: ch.caseId,
      actorId: xid,
      action: ch.actionType,
      description: ch.description ? `${ch.caseId}: ${ch.description}` : `${ch.caseId}: ${ch.actionType}`,
      timestamp: ch.createdAt,
    }));
  }

  for (const act of docketActivities) {
    const xid = String(act.performedByXID || '').trim().toUpperCase();
    const member = memberByXid.get(xid);
    if (!member) continue;
    const caseLabel = docketCaseNumberMap.get(String(act.docketId)) || String(act.docketId);
    recordNormalizedEvent(member, normalizeAuditEvent({
      docketId: caseLabel,
      actorId: xid,
      action: act.type,
      description: act.description ? `${caseLabel}: ${act.description}` : `${caseLabel}: ${act.type}`,
      timestamp: act.createdAt,
    }));
  }

  for (const logEntry of auditLogs) {
    const actorRaw = String(logEntry.performedBy || '').trim();
    const member = memberByXid.get(actorRaw.toUpperCase())
      || activeReports.find((m) => String(m.email || '').trim().toLowerCase() === actorRaw.toLowerCase());
    if (!member) continue;
    recordNormalizedEvent(member, normalizeAuditEvent({
      docketId: logEntry.entityId,
      actorId: member.xID || actorRaw,
      action: logEntry.action,
      description: `${logEntry.entityId}: ${logEntry.action}`,
      timestamp: logEntry.createdAt,
    }));
  }

  // Count historical QC fail / return transitions for active cases to detect multiple returns
  const openCaseIds = openCases.map((c) => c.caseId).filter(Boolean);
  const failedAudits = openCaseIds.length > 0
    ? await DocketAudit.find({
      firmId: firmIdStr,
      docketId: { $in: openCaseIds },
      $or: [{ qcOutcome: 'FAILED' }, { event: 'QC_ACTION', toState: 'IN_PROGRESS' }, { action: 'REJECTED' }],
    }).select('docketId').lean().catch(() => [])
    : [];

  const failCountByCaseId = new Map();
  for (const fa of failedAudits) {
    const id = String(fa.docketId || '');
    failCountByCaseId.set(id, (failCountByCaseId.get(id) || 0) + 1);
  }

  let awaitingCheckerReview = 0;
  let returnedMultipleTimesCount = 0;
  let dueWithin3DaysCount = 0;
  const attentionItems = [];
  const dueBoundary = new Date(windowEndUtc.getTime() + THREE_DAYS_MS);

  for (const docket of openCases) {
    if (isAwaitingCheckerReview(docket)) {
      awaitingCheckerReview += 1;
    }
    const returnsCount = Math.max(
      Number(docket.qc?.attempts || 0),
      failCountByCaseId.get(String(docket.caseId || '')) || 0
    );
    const isReturnedMulti = returnsCount >= 2;
    const dueDate = resolveDocketDueDate(docket);
    const isDueSoon = Boolean(dueDate && dueDate <= dueBoundary);

    if (isReturnedMulti) returnedMultipleTimesCount += 1;
    if (isDueSoon) dueWithin3DaysCount += 1;

    if (isReturnedMulti || isDueSoon) {
      const reasons = [];
      if (isReturnedMulti) reasons.push(`Returned ${returnsCount}x`);
      if (isDueSoon) {
        reasons.push(dueDate < windowEndUtc ? 'Overdue' : `Due ${getIstWindow(dueDate).dateKey}`);
      }
      attentionItems.push({
        caseId: docket.caseId || String(docket._id),
        caseNumber: docket.caseNumber || docket.caseId || null,
        title: docket.title || '',
        reason: reasons.join(' • '),
        dueDate: dueDate || null,
        returnCount: returnsCount,
        assigneeXID: docket.assignedToXID || null,
      });
    }
  }

  const activeUsers = [];
  const zeroActivityUsers = [];
  const distinctMovedDockets = new Set();
  let totalActivityEvents = 0;

  for (const member of activeReports) {
    const uid = normalizeId(member._id || member.id);
    const events = eventsByUserId.get(uid) || [];
    if (events.length === 0) {
      zeroActivityUsers.push({
        userId: uid,
        xID: member.xID || null,
        name: buildUserDisplayLabel(member),
        role: normalizeRole(member.role) || 'USER',
        statusText: ZERO_ACTIVITY_STATUS_TEXT,
      });
      continue;
    }

    const movedForUser = new Set();
    for (const evt of events) {
      totalActivityEvents += 1;
      if (evt.docketId && (MOVEMENT_ACTIONS.has(evt.action) || evt.fromState || evt.toState)) {
        movedForUser.add(evt.docketId);
        distinctMovedDockets.add(evt.docketId);
      }
    }
    if (movedForUser.size === 0) {
      events.forEach((evt) => {
        if (evt.docketId) {
          movedForUser.add(evt.docketId);
          distinctMovedDockets.add(evt.docketId);
        }
      });
    }

    activeUsers.push({
      userId: uid,
      xID: member.xID || null,
      name: buildUserDisplayLabel(member),
      role: normalizeRole(member.role) || 'USER',
      eventsCount: events.length,
      docketsMoved: movedForUser.size,
      highlights: [...new Set(events.map((evt) => evt.description).filter(Boolean))].slice(0, 6),
      readableSummary: '',
    });
  }

  activeUsers.sort((a, b) => b.eventsCount - a.eventsCount);
  attentionItems.sort((a, b) => b.returnCount - a.returnCount);

  return {
    metrics: {
      activeTeamMembers: activeUsers.length,
      totalTeamMembers: activeReports.length,
      docketsMoved: distinctMovedDockets.size,
      totalActivityEvents,
      awaitingCheckerReview,
      returnedMultipleTimesCount,
      dueWithin3DaysCount,
    },
    activeUsers,
    zeroActivityUsers,
    attentionItems: attentionItems.slice(0, 20),
  };
}

async function loadActiveFirmUsers(firmId) {
  const firmIdCandidates = buildFirmIdCandidates(firmId);
  return User.find({
    firmId: { $in: firmIdCandidates },
    status: { $nin: ['deleted', 'disabled', 'suspended', 'invited'] },
    isActive: { $ne: false },
  })
    .select('_id firmId xID name email primary_email role status isActive isPrimaryAdmin managerId reportsTo reportsToUserId')
    .lean();
}

async function getManagerEligibility({ firmId, user }) {
  if (!firmId || !user) {
    return { eligible: false, directReportsCount: 0, isPrimaryAdmin: false };
  }
  const firmUsers = await loadActiveFirmUsers(firmId);
  const managerRecord = firmUsers.find((u) => String(u._id) === String(user._id || user.id)) || user;
  const directReports = getDirectReportsForManager(managerRecord, firmUsers);
  const role = normalizeRole(managerRecord?.role || user?.role);
  return {
    eligible: directReports.length > 0,
    directReportsCount: directReports.length,
    isPrimaryAdmin: role === 'PRIMARY_ADMIN' || Boolean(user?.isPrimaryAdmin),
  };
}

async function generateEodDigestForManager({
  firm,
  manager,
  firmUsers,
  scope = 'DIRECT',
  now = new Date(),
  sendEmail = false,
  runGeminiTask = runFirmGeminiTask,
}) {
  const resolvedScope = scope === 'FIRM' ? 'FIRM' : 'DIRECT';
  const isPrimaryAdmin = normalizeRole(manager.role) === 'PRIMARY_ADMIN' || Boolean(manager.isPrimaryAdmin);
  if (resolvedScope === 'FIRM' && !isPrimaryAdmin) {
    const error = new Error('Only Primary Admin can access firm-wide EOD digests');
    error.statusCode = 403;
    throw error;
  }

  const directReports = getDirectReportsForManager(manager, firmUsers);
  if (directReports.length === 0) {
    const error = new Error('User has no active direct reports resolved under them');
    error.statusCode = 403;
    throw error;
  }

  const reportUsers = resolvedScope === 'FIRM'
    ? firmUsers.filter((u) => normalizeRole(u.role) !== 'SUPER_ADMIN' && String(u._id) !== String(manager._id))
    : directReports;

  const { dateKey, windowStartUtc, windowEndUtc } = getIstWindow(now);
  const snapshot = await aggregateEodMetricsForTeam({
    firmId: firm._id,
    reportUsers,
    allFirmScope: resolvedScope === 'FIRM',
    windowStartUtc,
    windowEndUtc,
  });

  const { narrative, narrativeSource } = await buildDigestNarrative({
    firmId: firm._id,
    metrics: snapshot.metrics,
    activeUsers: snapshot.activeUsers,
    attentionItems: snapshot.attentionItems,
    dateKey,
    runGeminiTask,
  });

  const summaryByUserId = new Map((narrative.userSummaries || []).map((s) => [String(s.userId), s.readableSummary]));
  const enrichedActiveUsers = snapshot.activeUsers.map((u) => ({
    ...u,
    readableSummary: summaryByUserId.get(String(u.userId)) || u.readableSummary || '',
  }));

  const digestPayload = {
    firmId: firm._id,
    managerId: manager._id,
    managerXID: manager.xID || null,
    managerName: buildUserDisplayLabel(manager),
    managerEmail: manager.primary_email || manager.email || '',
    scope: resolvedScope,
    dateKey,
    windowStartAt: windowStartUtc,
    windowEndAt: windowEndUtc,
    metrics: snapshot.metrics,
    attentionItems: snapshot.attentionItems,
    activeUsers: enrichedActiveUsers,
    zeroActivityUsers: snapshot.zeroActivityUsers,
    narrative,
    narrativeSource,
    generatedAt: windowEndUtc,
  };
  digestPayload.whatsappMarkdown = formatDigestForWhatsapp(digestPayload, firm.name || 'DocketsHQ');

  let emailStatus = sendEmail ? 'pending' : 'skipped';
  let emailSentAt = null;
  let emailError = null;

  if (sendEmail) {
    const recipient = manager.primary_email || manager.email;
    if (!recipient) {
      emailStatus = 'skipped';
    } else {
      const stalePendingCutoff = new Date(now.getTime() - 15 * 60 * 1000);
      let claimed = null;
      try {
        claimed = await EodDigest.findOneAndUpdate(
          {
            firmId: firm._id,
            managerId: manager._id,
            scope: resolvedScope,
            dateKey,
            $or: [
              { emailStatus: { $in: ['skipped', 'failed'] } },
              { emailStatus: 'pending', updatedAt: { $lt: stalePendingCutoff } },
            ],
          },
          { $set: { ...digestPayload, emailStatus: 'pending', emailSentAt: null, emailError: null } },
          { upsert: true, new: true, setDefaultsOnInsert: true }
        ).lean();
      } catch (err) {
        if (err && err.code === 11000) {
          const existing = await EodDigest.findOne({
            firmId: firm._id,
            managerId: manager._id,
            scope: resolvedScope,
            dateKey,
          }).lean();
          if (existing) return existing;
        }
        throw err;
      }

      if (!claimed) {
        const existing = await EodDigest.findOne({
          firmId: firm._id,
          managerId: manager._id,
          scope: resolvedScope,
          dateKey,
        }).lean();
        if (existing) return existing;
      }

      try {
        const subject = `[DocketsHQ] EOD Team Digest: ${firm.name || 'Practice'} (${dateKey})`;
        await emailService.sendDirectAuthEmail({
          to: recipient,
          subject,
          html: buildDigestEmailHtml(digestPayload, {
            firmName: firm.name || 'Your Practice',
            managerName: buildUserDisplayLabel(manager),
          }),
          text: digestPayload.whatsappMarkdown.replace(/\*/g, ''),
        });
        emailStatus = 'sent';
        emailSentAt = new Date();
      } catch (err) {
        emailStatus = 'failed';
        emailError = String(err?.message || 'email_send_failed').slice(0, 200);
        log.warn('[EOD_DIGEST] Email delivery failed', {
          firmId: String(firm._id),
          managerId: String(manager._id),
          message: emailError,
        });
      }
    }
  }

  const saved = await EodDigest.findOneAndUpdate(
    { firmId: firm._id, managerId: manager._id, scope: resolvedScope, dateKey },
    {
      $set: {
        ...digestPayload,
        emailStatus,
        emailSentAt,
        emailError,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();

  return saved;
}

async function getEodDigestsForViewer({
  firmId,
  user,
  scope = 'DIRECT',
  dateKey = null,
  autoGenerateToday = true,
  forceRegenerate = false,
  sendEmail = false,
}) {
  const firm = await Firm.findById(firmId).select('_id name settings.firm').lean();
  if (!firm) {
    const err = new Error('Firm not found');
    err.statusCode = 404;
    throw err;
  }

  const firmUsers = await loadActiveFirmUsers(firmId);
  const manager = firmUsers.find((u) => String(u._id) === String(user._id || user.id)) || user;
  const directReports = getDirectReportsForManager(manager, firmUsers);
  if (directReports.length === 0) {
    const err = new Error('EOD Digests are available only to users with at least 1 active direct report.');
    err.statusCode = 403;
    throw err;
  }

  const normalizedScope = String(scope || 'DIRECT').trim().toUpperCase() === 'FIRM' ? 'FIRM' : 'DIRECT';
  const isPrimaryAdmin = normalizeRole(manager.role) === 'PRIMARY_ADMIN' || Boolean(user?.isPrimaryAdmin);
  if (normalizedScope === 'FIRM' && !isPrimaryAdmin) {
    const err = new Error('Only Primary Admin can switch to Entire Firm digest view.');
    err.statusCode = 403;
    throw err;
  }

  const { dateKey: todayKey } = getIstWindow();
  const targetDateKey = !forceRegenerate && dateKey && /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : todayKey;

  let currentDigest = forceRegenerate
    ? null
    : await EodDigest.findOne({
      firmId: firm._id,
      managerId: manager._id,
      scope: normalizedScope,
      dateKey: targetDateKey,
    }).lean();

  if (!currentDigest && (forceRegenerate || (autoGenerateToday && targetDateKey === todayKey))) {
    currentDigest = await generateEodDigestForManager({
      firm,
      manager,
      firmUsers,
      scope: normalizedScope,
      sendEmail,
    });
  }

  const history = await EodDigest.find({
    firmId: firm._id,
    managerId: manager._id,
    scope: normalizedScope,
  })
    .select('dateKey scope metrics narrativeSource emailStatus generatedAt')
    .sort({ dateKey: -1 })
    .limit(14)
    .lean();

  return {
    eligibility: {
      eligible: true,
      directReportsCount: directReports.length,
      isPrimaryAdmin,
    },
    scope: normalizedScope,
    dateKey: targetDateKey,
    currentDigest,
    history,
  };
}

async function runScheduledEodDigests({ now = new Date() } = {}) {
  if (mongoose.connection.readyState === 0) {
    return { firmsScanned: 0, digestsSent: 0 };
  }

  const lockResult = await withLock(
    { key: 'scheduler:eod_digest', ttlSeconds: 300 },
    async () => {
      const ist = getIstWindow(now);
      const firms = await Firm.find({
        status: { $ne: 'deleted' },
        'settings.firm.eodDigestEnabled': { $ne: false },
      })
        .select('_id name settings.firm')
        .lean();

      let digestsSent = 0;

      for (const firm of firms) {
        const firmSettings = firm.settings?.firm || {};
        if (firmSettings.skipWeekends !== false && ist.isWeekend) {
          continue;
        }

        const configuredTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(firmSettings.eodDigestTime || '').trim())
          ? String(firmSettings.eodDigestTime).trim()
          : '19:00';

        if (ist.currentHHmm < configuredTime) {
          continue;
        }

        const firmUsers = await loadActiveFirmUsers(firm._id);
        const eligibleManagers = firmUsers.filter((candidate) => getDirectReportsForManager(candidate, firmUsers).length > 0);
        if (eligibleManagers.length === 0) continue;

        const alreadySent = await EodDigest.find({
          firmId: firm._id,
          dateKey: ist.dateKey,
          scope: 'DIRECT',
          emailStatus: 'sent',
        })
          .select('managerId')
          .lean();
        const sentManagerIds = new Set(alreadySent.map((d) => String(d.managerId)));

        for (const manager of eligibleManagers) {
          if (sentManagerIds.has(String(manager._id))) continue;
          try {
            const result = await generateEodDigestForManager({
              firm,
              manager,
              firmUsers,
              scope: 'DIRECT',
              now,
              sendEmail: true,
            });
            if (result?.emailStatus === 'sent') digestsSent += 1;
          } catch (err) {
            log.error('[EOD_DIGEST] Scheduled digest failed for manager', {
              firmId: String(firm._id),
              managerId: String(manager._id),
              message: err.message,
            });
          }
        }
      }

      return { firmsScanned: firms.length, digestsSent };
    }
  );

  if (lockResult.skipped) {
    return { firmsScanned: 0, digestsSent: 0, skipped: true };
  }
  return lockResult.value;
}

let eodSchedulerTimer = null;

function scheduleEodDigest() {
  if (eodSchedulerTimer) return;
  eodSchedulerTimer = setInterval(() => {
    runScheduledEodDigests().catch((err) => {
      log.error('[EOD_DIGEST] Scheduler sweep failed', { message: err.message });
    });
  }, SCHEDULER_CHECK_INTERVAL_MS);
  eodSchedulerTimer.unref?.();
  log.info('[EOD_DIGEST] Daily EOD digest scheduler registered');
}

module.exports = {
  ZERO_ACTIVITY_STATUS_TEXT,
  getIstWindow,
  aggregateEodMetricsForTeam,
  buildDeterministicNarrative,
  buildDigestNarrative,
  formatDigestForWhatsapp,
  buildDigestEmailHtml,
  getManagerEligibility,
  generateEodDigestForManager,
  getEodDigestsForViewer,
  runScheduledEodDigests,
  scheduleEodDigest,
};
