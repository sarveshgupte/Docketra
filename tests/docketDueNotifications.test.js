const assert = require('assert');

const notifications = [];
const existingRecords = [];
const queryCounts = { teamFind: 0, userFind: 0, notifFind: 0 };
let lastCaseQuery = null;

const CaseMock = {
  find: async (query) => {
    lastCaseQuery = query;
    return [];
  },
};
const TeamMock = {
  find(query) {
    queryCounts.teamFind += 1;
    const ids = new Set((query?._id?.$in || []).map(String));
    const firms = new Set((query?.firmId?.$in || []).map(String));
    const rows = [{ _id: 'T1', firmId: 'F1', isActive: true }]
      .filter((t) => ids.has(String(t._id)) && firms.has(String(t.firmId)) && t.isActive === true);
    return { select: () => ({ lean: async () => rows }) };
  },
};

const userFixtures = [
  { xID: 'XTEAMIDS', firmId: 'F1', status: 'active', isActive: true, teamIds: ['T1'] },
  { xID: 'XTEAMID', firmId: 'F1', status: 'active', isActive: true, teamId: 'T1' },
  { xID: 'XDELETED', firmId: 'F1', status: 'deleted', isActive: true, teamIds: ['T1'] },
  { xID: 'XINACTIVE', firmId: 'F1', status: 'active', isActive: false, teamIds: ['T1'] },
  { xID: 'XOTHERFIRM', firmId: 'F2', status: 'active', isActive: true, teamIds: ['T1'] },
];

const UserMock = {
  find(query) {
    queryCounts.userFind += 1;
    const wbIds = new Set((query?.$or?.[0]?.teamIds?.$in || query?.$or?.[1]?.teamId?.$in || []).map(String));
    const firmIds = new Set((query?.firmId?.$in || []).map(String));
    const rows = userFixtures.filter((u) => {
      const inTeamIds = Array.isArray(u.teamIds) && u.teamIds.map(String).some((id) => wbIds.has(id));
      const inTeamId = wbIds.has(String(u.teamId || ''));
      return (inTeamIds || inTeamId)
        && firmIds.has(String(u.firmId))
        && u.status !== 'deleted'
        && u.isActive === true;
    }).map((u) => ({ xID: u.xID, firmId: u.firmId, teamIds: u.teamIds, teamId: u.teamId }));
    return { select: () => ({ lean: async () => rows }) };
  },
};

const NotificationMock = {
  find(query) {
    queryCounts.notifFind += 1;
    const firmIds = new Set((query?.firmId?.$in || []).map(String));
    const docketIds = new Set((query?.docketId?.$in || []).map(String));
    const types = new Set(query?.type?.$in || []);
    const dueKeys = new Set(query?.['metadata.dueDateKey']?.$in || []);
    const rows = existingRecords.filter((n) => (
      firmIds.has(String(n.firmId))
      && docketIds.has(String(n.docketId))
      && types.has(n.type)
      && dueKeys.has(n.metadata?.dueDateKey)
    ));
    return { select: () => ({ lean: async () => rows }) };
  },
};

require.cache[require.resolve('../src/models/Case.model')] = { exports: CaseMock };
require.cache[require.resolve('../src/models/Team.model')] = { exports: TeamMock };
require.cache[require.resolve('../src/models/User.model')] = { exports: UserMock };
require.cache[require.resolve('../src/models/Notification.model')] = { exports: NotificationMock };
require.cache[require.resolve('../src/services/notification.service')] = { exports: {
  NotificationTypes: { DOCKET_DUE_SOON: 'DOCKET_DUE_SOON', DOCKET_OVERDUE: 'DOCKET_OVERDUE' },
  createNotification: async (payload) => {
    notifications.push(payload);
    if (payload.recipientXID === 'XNULL') return null;
    existingRecords.push({
      firmId: payload.firmId,
      userId: payload.recipientXID,
      docketId: payload.docketId,
      type: payload.type,
      metadata: { dueDateKey: payload.metadata?.dueDateKey },
    });
    return { _id: `n${notifications.length}` };
  },
}};

const { processDocketDueNotifications } = require('../src/services/docketDueNotification.service');

(async () => {
  const now = new Date('2026-05-22T10:00:00.000Z');
  CaseMock.find = async (query) => {
    lastCaseQuery = query;
    return [
      { caseId: 'D1', firmId: 'F1', dueDate: new Date('2026-05-23T09:00:00.000Z'), status: 'IN_PROGRESS', assignedToXID: 'x000001' },
      { caseId: 'D2', firmId: 'F1', dueDate: new Date('2026-05-24T10:00:00.000Z'), status: 'IN_PROGRESS', assignedToXID: 'X000001' },
      { caseId: 'D3', firmId: 'F1', dueDate: new Date('2026-05-21T10:00:00.000Z'), status: 'OPEN', assignedToXID: 'X000001' },
      { caseId: 'D4', firmId: 'F1', dueDate: new Date('2026-05-23T09:00:00.000Z'), status: 'FILED', assignedToXID: 'X000001' },
      { caseId: 'D5', firmId: 'F1', dueDate: null, status: 'OPEN', assignedToXID: 'X000001' },
      { caseId: 'D6', firmId: 'F1', dueDate: new Date('2026-05-23T08:00:00.000Z'), status: 'OPEN', assignedToXID: null, workbasketId: 'T1' },
      { caseId: 'D8', firmId: 'F1', dueDate: new Date('2026-05-23T07:00:00.000Z'), status: 'OPEN', assignedToXID: null, workbasketId: 'T1' },
    ];
  };

  notifications.length = 0;
  existingRecords.length = 0;
  queryCounts.teamFind = 0;
  queryCounts.userFind = 0;
  queryCounts.notifFind = 0;
  const firstRun = await processDocketDueNotifications({ now });

  // Assert Mongo query pushes down terminal-status and due-soon cutoff filters
  assert.ok(lastCaseQuery?.dueDate?.$lte instanceof Date, 'Case query must cap dueDate with $lte');
  assert.ok(Array.isArray(lastCaseQuery?.status?.$nin) && lastCaseQuery.status.$nin.includes('FILED'), 'Case query must exclude terminal statuses');

  // Assert batched O(1) lookups regardless of docket/recipient count
  assert.equal(queryCounts.teamFind, 1, 'Team.find should be called once per sweep');
  assert.equal(queryCounts.userFind, 1, 'User.find should be called once per sweep');
  assert.equal(queryCounts.notifFind, 1, 'Notification.find should be called once per sweep');

  assert.equal(notifications.some((n) => n.docketId === 'D1' && n.type === 'DOCKET_DUE_SOON' && n.recipientXID === 'X000001'), true);
  assert.equal(notifications.some((n) => n.docketId === 'D2'), false);
  assert.equal(notifications.some((n) => n.docketId === 'D3' && n.type === 'DOCKET_OVERDUE'), true);
  assert.equal(notifications.some((n) => n.docketId === 'D4'), false);
  assert.equal(notifications.some((n) => n.docketId === 'D5'), false);
  assert.equal(notifications.some((n) => n.docketId === 'D6' && n.recipientXID === 'XTEAMIDS'), true);
  assert.equal(notifications.some((n) => n.docketId === 'D6' && n.recipientXID === 'XTEAMID'), true);
  assert.equal(notifications.some((n) => n.docketId === 'D8' && n.recipientXID === 'XTEAMIDS'), true);
  assert.equal(notifications.some((n) => n.recipientXID === 'XDELETED' || n.recipientXID === 'XINACTIVE' || n.recipientXID === 'XOTHERFIRM'), false);
  assert.equal(firstRun.created, notifications.length);

  const firstCount = notifications.length;
  await processDocketDueNotifications({ now });
  assert.equal(notifications.length, firstCount);

  CaseMock.find = async () => ([
    { caseId: 'D1', firmId: 'F1', dueDate: new Date('2026-05-23T09:30:00.000Z'), status: 'IN_PROGRESS', assignedToXID: 'X000001' },
  ]);
  await processDocketDueNotifications({ now });
  assert.equal(notifications.length, firstCount + 1);

  CaseMock.find = async () => ([
    { caseId: 'D7', firmId: 'F1', dueDate: new Date('2026-05-23T09:30:00.000Z'), status: 'IN_PROGRESS', assignedToXID: 'XNULL' },
  ]);
  const nullRun = await processDocketDueNotifications({ now });
  assert.equal(nullRun.created, 0);

  console.log('docketDueNotifications.test.js passed');
})();
