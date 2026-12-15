const mongoose = require('mongoose');
const Case = require('../models/Case.model');
const Client = require('../models/Client.model');
const DocketException = require('../models/DocketException.model');
const log = require('../utils/log');

// Helper to check if a client display ID is restricted for the current user
const isClientRestricted = (user, clientDisplayId) => {
  return Array.isArray(user?.restrictedClientIds) && user.restrictedClientIds.includes(clientDisplayId);
};

// Helper to fetch restricted client ObjectIds for filter queries
const getRestrictedClientIds = async (firmId, userRestrictedDisplayIds) => {
  if (!Array.isArray(userRestrictedDisplayIds) || userRestrictedDisplayIds.length === 0) {
    return [];
  }
  const restrictedClients = await Client.find({
    firmId,
    clientId: { $in: userRestrictedDisplayIds },
  }).select('_id').lean();
  return restrictedClients.map((c) => c._id);
};

const CLIENT_DELAY_EXCEPTION_TYPES = [
  'query_raised',
  'DSC_authorisation_pending',
  'client_delay',
  'payment_pending',
  'data_mismatch',
];

const ALL_CLIENT_PORTAL_EXCEPTION_TYPES = ['portal_issue', ...CLIENT_DELAY_EXCEPTION_TYPES];

// State mapping: Internal docket detailed states to client-safe statuses
const mapToClientSafeStatus = (caseItem) => {
  // If there are active exceptions, they override standard status mapping
  if (Array.isArray(caseItem.activeExceptions) && caseItem.activeExceptions.length > 0) {
    const hasPortalIssue = caseItem.activeExceptions.some((ex) => ex.exceptionType === 'portal_issue');
    if (hasPortalIssue) {
      return 'portal_issue';
    }
    const hasClientDelay = caseItem.activeExceptions.some((ex) =>
      CLIENT_DELAY_EXCEPTION_TYPES.includes(ex.exceptionType)
    );
    if (hasClientDelay) {
      return 'requested_from_client';
    }
  }

  const status = String(caseItem.status || '').toUpperCase();
  const complianceState = String(caseItem.compliance_state || caseItem.complianceState || '');
  const pendingReason = String(caseItem.pendingReason || '');
  const approvalStatus = caseItem.approval_stage?.status || caseItem.approvalStage?.status;

  if (status === 'FILED') {
    return 'filed';
  }
  if (['RESOLVED', 'CLOSED'].includes(status)) {
    return 'closed';
  }
  if (
    complianceState === 'blocked' ||
    pendingReason === 'blocked' ||
    caseItem.blockerType ||
    status === 'QC_FAILED'
  ) {
    return 'portal_issue';
  }
  if (
    complianceState === 'awaiting_client' ||
    pendingReason === 'waiting_client' ||
    status === 'PENDING' ||
    status === 'PENDED'
  ) {
    return 'requested_from_client';
  }
  if (
    ['QC_PENDING', 'SUBMITTED', 'UNDER_REVIEW'].includes(status) ||
    approvalStatus === 'pending'
  ) {
    return 'awaiting_approval';
  }
  return 'under_preparation';
};

// Next action detection based on pended states and checklist requests
const getNextActionFromClient = (caseItem, clientSafeStatus) => {
  if (clientSafeStatus === 'requested_from_client') {
    if (Array.isArray(caseItem.checklist) && caseItem.checklist.length > 0) {
      const pendingItem = caseItem.checklist.find(
        (item) => !item.completed && item.status === 'requested'
      );
      if (pendingItem) {
        return `Please upload: ${pendingItem.title}`;
      }
    }
    return 'Please provide requested information or documents';
  }
  return 'None (Awaiting firm action)';
};

// Generate direct upload request links for document intakes
const getDocumentRequestLink = (caseItem, clientSafeStatus) => {
  const displayId = caseItem.caseId || caseItem.caseNumber;
  if (clientSafeStatus === 'requested_from_client') {
    return `/clients/upload/${displayId}`;
  }
  return null;
};

// Sanitize case record into a lightweight client-safe view (removes staff, budgets, and internal notes)
const transformToClientSafeView = (caseItem) => {
  const clientSafeStatus = mapToClientSafeStatus(caseItem);
  const nextAction = getNextActionFromClient(caseItem, clientSafeStatus);
  const documentRequestLink = getDocumentRequestLink(caseItem, clientSafeStatus);

  return {
    caseId: caseItem.caseId || caseItem.caseNumber,
    serviceName: caseItem.title,
    period: caseItem.obligation_period || caseItem.obligationPeriod || 'N/A',
    status: clientSafeStatus,
    nextAction,
    dueDate: caseItem.dueDate || caseItem.statutory_due_date || null,
    documentRequestLink,
  };
};

const INTRINSIC_FILED = { status: 'FILED' };
const INTRINSIC_CLOSED = { status: { $in: ['RESOLVED', 'CLOSED'] } };
const INTRINSIC_PORTAL_ISSUE = {
  $or: [
    { compliance_state: 'blocked' },
    { pendingReason: 'blocked' },
    { blockerType: { $exists: true, $nin: [null, ''] } },
    { status: 'QC_FAILED' },
  ],
};
const INTRINSIC_REQUESTED_FROM_CLIENT = {
  $or: [
    { compliance_state: 'awaiting_client' },
    { pendingReason: 'waiting_client' },
    { status: { $in: ['PENDING', 'PENDED'] } },
  ],
};
const INTRINSIC_AWAITING_APPROVAL = {
  $or: [
    { status: { $in: ['QC_PENDING', 'SUBMITTED', 'UNDER_REVIEW'] } },
    { 'approval_stage.status': 'pending' },
  ],
};

// Translates a client-safe status filter into a MongoDB Case condition matching mapToClientSafeStatus precedence.
const buildClientStatusFilter = ({ status, portalIssueIds = [], clientDelayIds = [] }) => {
  const notPortalIssueEx = portalIssueIds.length ? [{ _id: { $nin: portalIssueIds } }] : [];
  const notClientDelayEx = clientDelayIds.length ? [{ _id: { $nin: clientDelayIds } }] : [];
  const noOverrideEx = [...notPortalIssueEx, ...notClientDelayEx];
  const notFiledOrClosed = [{ $nor: [INTRINSIC_FILED, INTRINSIC_CLOSED] }];

  switch (status) {
    case 'portal_issue': {
      const intrinsicBranch = {
        $and: [...notClientDelayEx, ...notFiledOrClosed, INTRINSIC_PORTAL_ISSUE],
      };
      return portalIssueIds.length
        ? { $or: [{ _id: { $in: portalIssueIds } }, intrinsicBranch] }
        : intrinsicBranch;
    }
    case 'requested_from_client': {
      const intrinsicBranch = {
        $and: [
          ...notPortalIssueEx,
          ...notFiledOrClosed,
          { $nor: [INTRINSIC_PORTAL_ISSUE] },
          INTRINSIC_REQUESTED_FROM_CLIENT,
        ],
      };
      const delayBranch = clientDelayIds.length
        ? [{ $and: [...notPortalIssueEx, { _id: { $in: clientDelayIds } }] }]
        : [];
      return delayBranch.length
        ? { $or: [...delayBranch, intrinsicBranch] }
        : intrinsicBranch;
    }
    case 'filed':
      return { $and: [...noOverrideEx, INTRINSIC_FILED] };
    case 'closed':
      return { $and: [...noOverrideEx, INTRINSIC_CLOSED] };
    case 'awaiting_approval':
      return {
        $and: [
          ...noOverrideEx,
          ...notFiledOrClosed,
          { $nor: [INTRINSIC_PORTAL_ISSUE, INTRINSIC_REQUESTED_FROM_CLIENT] },
          INTRINSIC_AWAITING_APPROVAL,
        ],
      };
    case 'under_preparation':
      return {
        $and: [
          ...noOverrideEx,
          {
            $nor: [
              INTRINSIC_FILED,
              INTRINSIC_CLOSED,
              INTRINSIC_PORTAL_ISSUE,
              INTRINSIC_REQUESTED_FROM_CLIENT,
              INTRINSIC_AWAITING_APPROVAL,
            ],
          },
        ],
      };
    default:
      return null;
  }
};

const getClientStatusView = async (req, res) => {
  try {
    const firmId = req.user?.firmId;
    const { page = 1, limit = 20, clientId, status } = req.query;
    const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const query = {
      firmId,
      status: { $nin: ['DRAFT', 'SUBMITTED', 'REJECTED'] }, // Hide early draft or rejected dockets from client portal
    };

    // 1. Resolve restricted client ObjectIds
    const restrictedIds = await getRestrictedClientIds(firmId, req.user?.restrictedClientIds);

    // 2. Resolve allowed client ObjectIds (for client users)
    let filteredAllowed = null;
    if (req.user?.role === 'USER') {
      const allowedIds = [];
      if (req.user.defaultClientId) {
        allowedIds.push(new mongoose.Types.ObjectId(req.user.defaultClientId));
      }
      if (Array.isArray(req.user.clientAccess)) {
        req.user.clientAccess.forEach((id) => allowedIds.push(new mongoose.Types.ObjectId(id)));
      }

      // Intersect allowed client IDs with restricted ones
      filteredAllowed = allowedIds.filter(
        (id) => !restrictedIds.some((rid) => String(rid) === String(id))
      );
      query.clientId = { $in: filteredAllowed };
    } else if (restrictedIds.length > 0) {
      query.clientId = { $nin: restrictedIds };
    }

    // Specific Client filter (if requested in query)
    if (clientId) {
      if (filteredAllowed && !filteredAllowed.some((id) => String(id) === String(clientId))) {
        return res.status(403).json({ success: false, message: 'Access denied to this client' });
      }
      if (restrictedIds.some((rid) => String(rid) === String(clientId))) {
        return res.status(403).json({ success: false, message: 'Access denied to this client' });
      }
      query.clientId = new mongoose.Types.ObjectId(clientId);
    }

    // Translate client-safe status filter into MongoDB query before pagination
    let preloadedExceptionsByCaseId = null;
    if (status) {
      const firmExceptions = await DocketException.find({
        firmId,
        status: { $in: ['open', 'monitoring'] },
        exceptionType: { $in: ALL_CLIENT_PORTAL_EXCEPTION_TYPES },
      }).lean();

      const portalIssueIds = [];
      const clientDelayIds = [];
      preloadedExceptionsByCaseId = new Map();
      firmExceptions.forEach((ex) => {
        const caseKey = String(ex.caseInternalId);
        if (!preloadedExceptionsByCaseId.has(caseKey)) {
          preloadedExceptionsByCaseId.set(caseKey, []);
        }
        preloadedExceptionsByCaseId.get(caseKey).push(ex);
        if (ex.exceptionType === 'portal_issue') {
          portalIssueIds.push(ex.caseInternalId);
        } else {
          clientDelayIds.push(ex.caseInternalId);
        }
      });

      const statusFilter = buildClientStatusFilter({ status, portalIssueIds, clientDelayIds });
      if (statusFilter) {
        query.$and = [...(query.$and || []), statusFilter];
      }
    }

    const cases = await Case.find(query)
      .select('caseId caseNumber title status compliance_state pendingReason blockerType approval_stage dueDate statutory_due_date obligation_period obligationPeriod checklist')
      .sort({ dueDate: 1, createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean();

    const total = await Case.countDocuments(query);

    // Hydrate active exceptions for retrieved page (reuse firm exceptions if already fetched)
    if (cases.length > 0) {
      if (preloadedExceptionsByCaseId) {
        cases.forEach((c) => {
          c.activeExceptions = preloadedExceptionsByCaseId.get(String(c._id)) || [];
        });
      } else {
        const caseInternalIds = cases.map((c) => c._id);
        const activeExceptions = await DocketException.find({
          firmId,
          caseInternalId: { $in: caseInternalIds },
          status: { $in: ['open', 'monitoring'] },
        }).lean();

        cases.forEach((c) => {
          c.activeExceptions = activeExceptions.filter(
            (ex) => String(ex.caseInternalId) === String(c._id)
          );
        });
      }
    }

    const finalData = cases.map(transformToClientSafeView);

    return res.json({
      success: true,
      data: finalData,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        pages: Math.ceil(total / limitNum) || 1,
      },
    });
  } catch (error) {
    log.error('CLIENT_STATUS_VIEW_FETCH_FAILED', { message: error.message, stack: error.stack });
    return res.status(500).json({ success: false, message: 'Failed to fetch client status view' });
  }
};

const getClientStatusViewByCaseId = async (req, res) => {
  try {
    const firmId = req.user?.firmId;
    const { caseId } = req.params;

    const caseItem = await Case.findOne({
      firmId,
      $or: [{ caseId }, { caseNumber: caseId }],
      status: { $nin: ['DRAFT', 'SUBMITTED', 'REJECTED'] },
    }).lean();

    if (!caseItem) {
      return res.status(404).json({ success: false, message: 'Docket not found' });
    }

    // Enforce visibility bounds
    if (isClientRestricted(req.user, caseItem.clientId)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: Client is restricted',
        code: 'CLIENT_ACCESS_RESTRICTED',
      });
    }

    // If client user, verify they have permission to access the docket's client
    if (req.user?.role === 'USER') {
      const allowedClientIds = [];
      if (req.user.defaultClientId) allowedClientIds.push(String(req.user.defaultClientId));
      if (Array.isArray(req.user.clientAccess)) {
        req.user.clientAccess.forEach((id) => allowedClientIds.push(String(id)));
      }

      // Fetch client ObjectId corresponding to docket clientId display ID
      const client = await Client.findOne({ clientId: caseItem.clientId, firmId }).lean();
      if (!client || !allowedClientIds.includes(String(client._id))) {
        return res.status(403).json({ success: false, message: 'Access denied to this docket' });
      }
    }

    // Query active exceptions for this specific case
    const activeExceptions = await DocketException.find({
      firmId,
      caseInternalId: caseItem._id,
      status: { $in: ['open', 'monitoring'] },
    }).lean();
    caseItem.activeExceptions = activeExceptions;

    const safeView = transformToClientSafeView(caseItem);

    return res.json({
      success: true,
      data: safeView,
    });
  } catch (error) {
    log.error('DOCKET_CLIENT_STATUS_FETCH_FAILED', { message: error.message, stack: error.stack });
    return res.status(500).json({ success: false, message: 'Failed to fetch docket client status' });
  }
};

module.exports = {
  getClientStatusView,
  getClientStatusViewByCaseId,
};
