const Case = require('../models/Case.model');
const Task = require('../models/Task');
const ClientRepository = require('../repositories/ClientRepository');
const AttachmentRepository = require('../repositories/AttachmentRepository');
const { mapClientResponse } = require('../mappers/client.mapper');
const { generateNextClientId } = require('../services/clientIdGenerator');
const { isFirmGrantUnexpired, isFirmUnlimitedPilot } = require('../constants/subscriptionPlans');
const log = require('../utils/log');
const { 
  logFactSheetCreated, 
  logFactSheetUpdated, 
  logFactSheetFileAdded, 
  logFactSheetFileRemoved,
  logClientFactSheetAction
} = require('../services/clientFactSheetAudit.service');
const { getMimeType, sanitizeFilename } = require('../utils/fileUtils');
const { StorageProviderFactory } = require('../services/storage/StorageProviderFactory');
const { areFileUploadsDisabled } = require('../services/featureFlags.service');
const wrapWriteHandler = require('../middleware/wrapWriteHandler');
const { executeWrite } = require('../utils/executeWrite');
const { incrementTenantMetric } = require('../services/tenantMetrics.service');
const { CANONICAL_CLIENT_STATUSES } = require('../utils/clientStatus');
const Firm = require('../models/Firm.model');
const User = require('../models/User.model');
const { ensureDefaultClientForFirm } = require('../services/defaultClient.service');
const { parseBooleanQuery } = require('../utils/query.utils');
const { escapeRegExp } = require('../utils/regexp.utils');
const { sanitizePayload, enforceAllowedFields, PayloadValidationError } = require('../utils/payloadValidation');
const cfsDriveService = require('../services/cfsDrive.service');
const { clientProfileStorageService } = require('../services/clientProfileStorage.service');
const { persistClientProfileOrRollback } = require('../services/clientProfileWriteGuard.service');
const directUploadService = require('../services/directUpload.service');
const { buildWorkflowMeta, logWorkflowEvent } = require('../utils/workflowDiagnostics');
const { resolveFirmMemoryScope } = require('../services/firmMemoryScope.service');
const { ensureTenantKey, resolveTenantKeyTenantId, resolveTenantKeyCandidates } = require('../security/encryption.service');
const { sendOtp: sendCentralOtp, verifyOtp: verifyCentralOtp } = require('../services/otp.service');
const { logAuthEvent } = require('../services/audit.service');
const { logAuditEvent } = require('../services/adminActionAudit.service');
const mcaService = require('../services/mca.service');
const { sendEmail } = require('../services/email.service');
const { sendWhatsAppMessage } = require('../services/whatsappIngestion.service');
const jwt = require('jsonwebtoken');

const usedClientStatusOtpJti = new Map();
const CLIENT_STATUS_OTP_PURPOSE = 'client_status_change';

const getClientAccessContext = (req, res, message) => {
  const firmId = req.user?.firmId;
  if (!firmId) {
    res.status(403).json({
      success: false,
      message,
    });
    return null;
  }

  return {
    firmId,
    ownershipFirmId: req.ownershipFirmId || req.firm?.ownershipFirmId || null,
    role: req.user?.role,
  };
};

const normalizeClientList = (clients) => (Array.isArray(clients) ? clients : []);

const normalizeString = (value) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
};

const pruneUsedClientStatusOtpJti = () => {
  const now = Date.now();
  for (const [jti, usedUntil] of usedClientStatusOtpJti.entries()) {
    if (!usedUntil || usedUntil <= now) {
      usedClientStatusOtpJti.delete(jti);
    }
  }
};

const resolveClientStatusOtpIdentifier = async (req) => {
  const directEmail = String(req.user?.primary_email || req.user?.email || '').trim().toLowerCase();
  if (directEmail) return directEmail;

  const normalizedXid = String(req.user?.xID || req.user?.xid || '').trim().toUpperCase();
  if (!normalizedXid) return '';

  const user = await User.findOne({
    $or: [{ xID: normalizedXid }, { xid: normalizedXid }],
  }).select('primary_email email');

  return String(user?.primary_email || user?.email || '').trim().toLowerCase();
};

const ensureClientStatusOtpVerification = async (req, res) => {
  const verificationToken = String(req.body?.verificationToken || '').trim();
  if (!verificationToken) {
    res.status(403).json({
      success: false,
      code: 'CLIENT_STATUS_OTP_REQUIRED',
      message: 'OTP verification is required before changing client status.',
    });
    return false;
  }

  try {
    pruneUsedClientStatusOtpJti();
    const decoded = jwt.verify(verificationToken, process.env.JWT_SECRET, {
      issuer: 'docketra',
      audience: 'docketra-api',
      algorithms: ['HS256'],
    });

    if (decoded?.type !== 'otp_verification' || decoded?.purpose !== CLIENT_STATUS_OTP_PURPOSE) {
      res.status(403).json({
        success: false,
        code: 'INVALID_CLIENT_STATUS_VERIFICATION',
        message: 'Client status verification is invalid or expired.',
      });
      return false;
    }

    const jti = String(decoded?.jti || '').trim();
    if (!jti) {
      res.status(403).json({
        success: false,
        code: 'INVALID_CLIENT_STATUS_VERIFICATION',
        message: 'Client status verification is invalid or expired.',
      });
      return false;
    }

    const usedUntil = usedClientStatusOtpJti.get(jti);
    if (usedUntil && usedUntil > Date.now()) {
      res.status(403).json({
        success: false,
        code: 'CLIENT_STATUS_VERIFICATION_REUSED',
        message: 'This OTP verification has already been used. Request a new code.',
      });
      return false;
    }

    const expectedIdentifier = await resolveClientStatusOtpIdentifier(req);
    if (!expectedIdentifier || decoded.identifier !== expectedIdentifier) {
      res.status(403).json({
        success: false,
        code: 'CLIENT_STATUS_IDENTIFIER_MISMATCH',
        message: 'Client status verification does not match the signed-in user.',
      });
      return false;
    }

    const expiryMs = Number(decoded?.exp || 0) * 1000;
    if (expiryMs > Date.now()) {
      usedClientStatusOtpJti.set(jti, expiryMs);
    }

    return true;
  } catch {
    res.status(403).json({
      success: false,
      code: 'INVALID_CLIENT_STATUS_VERIFICATION',
      message: 'Client status verification is invalid or expired.',
    });
    return false;
  }
};


const hydrateClientFromProfileIfAvailable = async (firmId, client) => {
  if (!client) return client;
  try {
    const profile = await clientProfileStorageService.getClientProfile({ firmId, client });
    if (!profile) {
      const fallback = typeof client.toObject === 'function' ? client.toObject() : { ...client };
      fallback.profileWarning = 'client_profile_unavailable';
      return fallback;
    }
    return clientProfileStorageService.hydrateClientWithProfile(client, profile);
  } catch (error) {
    log.warn('CLIENT_PROFILE_HYDRATE_FAILED', {
      firmId: String(firmId || ''),
      clientId: client?.clientId || null,
      message: error.message,
    });
    const fallback = typeof client.toObject === 'function' ? client.toObject() : { ...client };
    fallback.profileWarning = 'client_profile_unavailable';
    return fallback;
  }
};
const setNoCacheHeaders = (res) => {
  const headers = {
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    Pragma: 'no-cache',
    Expires: '0',
  };
  if (typeof res.set === 'function') {
    res.set(headers);
    return;
  }
  if (typeof res.setHeader === 'function') {
    Object.entries(headers).forEach(([key, value]) => res.setHeader(key, value));
  }
};

const buildClientListResponse = (clients = []) => {
  const normalizedClients = normalizeClientList(clients);

  return {
    success: true,
    data: normalizedClients,
    clients: normalizedClients,
    total: normalizedClients.length,
  };
};

const parsePositiveInteger = (value, fallback, max = 100) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
};

const buildClientLogContext = (req, extra = {}) => ({
  firmId: req.user?.firmId || req.firmId || null,
  requestId: req.requestId || req.headers?.['x-request-id'] || null,
  userId: req.user?._id || req.user?.id || null,
  route: req.originalUrl || req.url || null,
  ...extra,
});

const logClientError = (event, req, error, extra = {}) => {
  log.error(event, buildClientLogContext(req, {
    ...extra,
    error: "Internal server error",
    ...(error.stack ? { stack: error.stack } : {}),
  }));
};

const logClientWarn = (event, req, extra = {}) => {
  log.warn(event, buildClientLogContext(req, extra));
};

const isStorageDisabled = async (ownershipFirmId) => {
  if (!ownershipFirmId) return true;
  const firm = await Firm.findById(ownershipFirmId).select('storage.mode').lean();
  return firm?.storage?.mode !== 'firm_connected';
};

const setupClientStorage = async ({ req, userFirmId, ownershipFirmId, clientId, clientMongoId }) => {
  log.info('CLIENT_STORAGE_SETUP_STARTED', buildClientLogContext(req, {
    clientId,
    clientMongoId,
  }));

  if (await isStorageDisabled(ownershipFirmId)) {
    logClientWarn('CLIENT_STORAGE_SETUP_SKIPPED', req, {
      clientId,
      clientMongoId,
      reason: 'Storage is only available when a firm has connected their own storage (firm_connected mode)',
    });
    // Keep legacy event name for existing dashboards/alerts.
    logClientWarn('CFS_FOLDER_CREATION_SKIPPED', req, {
      clientId,
      reason: 'Storage is only available when a firm has connected their own storage (firm_connected mode)',
    });
    return;
  }

  const cfsDriveService = require('../services/cfsDrive.service');
  const provider = await StorageProviderFactory.getProvider(userFirmId);
  const folderIds = await cfsDriveService.createClientCFSFolderStructure(
    userFirmId.toString(),
    clientId,
    provider
  );

  await ClientRepository.updateByClientId(userFirmId, clientId, {
    $set: { drive: folderIds },
  });
};

/**
 * Client Controller for Direct Client Management
 * 
 * PR #39: Admin can directly manage clients
 * Key Features:
 * - Auto-generated immutable clientId
 * - Create, edit, enable/disable operations
 * - No hard deletes - only soft delete via isActive flag
 * - Disabled clients cannot be used for new cases
 */

/**
 * Get all clients
 * GET /api/clients
 * Query param: activeOnly=true for only active clients
 * Query param: forCreateCase=true to get clients for case creation (always includes Default Client)
 */
const getClients = async (req, res) => {
  const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to access clients');
  if (!accessContext) return;

  try {
    // Self-heal invariant: each firm must always have its own default/system client.
    // When older tenants are missing this record, admin client listing can fail
    // across related flows (case creation, permissions, and client management).
    const firm = accessContext.ownershipFirmId
      ? await Firm.findById(accessContext.ownershipFirmId).select('_id name defaultClientId')
      : null;
    try {
      await ensureDefaultClientForFirm(firm || accessContext.firmId);
    } catch (defaultClientError) {
      log.warn('CLIENT_DEFAULT_SELF_HEAL_FAILED', buildClientLogContext(req, {
        firmId: String(accessContext.firmId || ''),
        message: defaultClientError.message,
      }));
    }

    setNoCacheHeaders(res);
    const { activeOnly, forCreateCase, search } = req.query;
    const page = parsePositiveInteger(req.query.page, 1, 100000);
    const limit = parsePositiveInteger(req.query.limit, 25, 200);
    const skip = (page - 1) * limit;
    const shouldFilterActiveOnly = parseBooleanQuery(activeOnly);
    const shouldLoadForCreateCase = parseBooleanQuery(forCreateCase);
    const normalizedSearch = normalizeString(search);

    const memoryScope = resolveFirmMemoryScope(req);
    if (memoryScope.errorStatus) {
      return res.status(memoryScope.errorStatus).json({ success: false, message: memoryScope.errorMessage });
    }

    if (!memoryScope.hasFirmWideAccess && memoryScope.scopedClientIds.length === 0 && !shouldLoadForCreateCase) {
      return res.json({
        ...buildClientListResponse([]),
        pagination: { page, limit, total: 0, pages: 0 },
      });
    }

    const filter = shouldLoadForCreateCase || shouldFilterActiveOnly
      ? { isActive: true }
      : {};

    if (!memoryScope.hasFirmWideAccess) {
      if (shouldLoadForCreateCase) {
        const scopedClientClause = memoryScope.scopedClientIds.length > 0
          ? [{ _id: { $in: memoryScope.scopedClientIds } }]
          : [];
        filter.$or = [
          ...scopedClientClause,
          { isDefaultClient: true },
          { isSystemClient: true },
          { isInternal: true },
          { clientId: 'C000001' },
        ];
      } else {
        filter._id = { $in: memoryScope.scopedClientIds };
      }
    }
    if (normalizedSearch) {
      const escapedSearch = normalizedSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchClause = {
        $or: [
        { clientId: { $regex: escapedSearch, $options: 'i' } },
        { businessName: { $regex: escapedSearch, $options: 'i' } },
        { businessEmail: { $regex: escapedSearch, $options: 'i' } },
        ],
      };
      if (Array.isArray(filter.$or)) {
        filter.$and = [{ $or: filter.$or }, searchClause];
        delete filter.$or;
      } else {
        Object.assign(filter, searchClause);
      }
    }

    const [clients, total] = await Promise.all([
      ClientRepository.find(
        accessContext.firmId,
        filter,
        accessContext.role,
        {
          select: 'clientId businessName businessEmail primaryContactNumber contactPersonName contactPersonDesignation contactPersonPhoneNumber contactPersonEmailAddress status isActive isSystemClient isInternal isDefaultClient createdAt profileRef',
          sort: { clientId: 1 },
          limit,
          skip,
          logContext: buildClientLogContext(req, { model: 'Client' }),
        }
      ),
      ClientRepository.count(accessContext.firmId, filter),
    ]);

    const hydratedClients = await Promise.all(normalizeClientList(clients).map((client) => hydrateClientFromProfileIfAvailable(accessContext.firmId, client)));
    const normalizedClients = hydratedClients.map(mapClientResponse);
    return res.json({
      ...buildClientListResponse(normalizedClients),
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    logClientError('CLIENT_LIST_ERROR', req, error, {
      query: req.query || {},
      code: error?.code || null,
      operational: Boolean(error?.operational),
    });
    if (error?.code === 'TENANT_KEY_MISSING') {
      log.warn('CLIENT_ENCRYPTION_KEY_REPAIR_REQUIRED', buildClientLogContext(req, {
        action: 'read_only_mode',
      }));
      return res.status(503).json({
        success: false,
        code: 'TENANT_KEY_MISSING',
        message: 'Client data encryption key is missing for this firm. Run tenant key repair before loading clients.',
        action: 'read_only_mode',
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Error fetching clients',
    });
  }
};

const repairClientEncryptionKey = async (req, res) => {
  const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to repair client encryption');
  if (!accessContext) return;
  const role = String(accessContext.role || '').toUpperCase();
  if (!['PRIMARY_ADMIN', 'ADMIN'].includes(role)) {
    return res.status(403).json({ success: false, message: 'Only admins can repair client encryption setup.' });
  }
  try {
    const keyId = await resolveTenantKeyTenantId(accessContext.firmId, {
      logContext: buildClientLogContext(req, { role }),
    });
    if (keyId) {
      log.info('CLIENT_ENCRYPTION_KEY_REPAIR_AVAILABLE', buildClientLogContext(req, { keyTenantId: String(keyId) }));
      return res.json({ success: true, repaired: false, message: 'Client encryption key already configured.' });
    }
    const candidateTenantIds = await resolveTenantKeyCandidates(accessContext.firmId);
    const hasEncryptedDataChecks = await Promise.all(candidateTenantIds.map(async (candidateTenantId) => {
      const encryptedCount = await ClientRepository.count(candidateTenantId, {
        $or: [{ businessEmail: { $regex: '^enc:v1:' } }, { primaryContactNumber: { $regex: '^enc:v1:' } }],
      });
      return encryptedCount > 0;
    }));
    const encryptedDataExistsAcrossCandidates = hasEncryptedDataChecks.some(Boolean);
    if (encryptedDataExistsAcrossCandidates) {
      log.warn('CLIENT_ENCRYPTION_KEY_REPAIR_FAILED', buildClientLogContext(req, { reason: 'encrypted_client_data_exists' }));
      return res.status(409).json({ success: false, code: 'TENANT_KEY_REPAIR_BLOCKED', message: 'Encrypted client data exists. Manual recovery is required.' });
    }
    const canonicalTenantId = String(candidateTenantIds[0] || accessContext.firmId);
    await ensureTenantKey(canonicalTenantId);
    log.info('CLIENT_ENCRYPTION_KEY_REPAIR_SUCCEEDED', buildClientLogContext(req, {
      repairedTenantId: canonicalTenantId,
      canonicalTenantId,
    }));
    return res.json({ success: true, repaired: true, message: 'Client encryption key bootstrap completed.' });
  } catch (error) {
    log.error('CLIENT_ENCRYPTION_KEY_REPAIR_FAILED', buildClientLogContext(req, { message: error.message }));
    return res.status(500).json({ success: false, message: 'Client encryption repair failed.' });
  }
};

/**
 * Get client by clientId
 * GET /api/clients/:clientId
 */
const getClientById = async (req, res) => {
  const startedAt = Date.now();
  try {
    const { clientId } = req.params;
    const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to access clients');
    if (!accessContext) return;
    const client = await ClientRepository.findByClientId(accessContext.firmId, clientId, accessContext.role, {
      logContext: buildClientLogContext(req, { model: 'Client', clientId }),
    });
    
    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }
    
    const hydratedClient = await hydrateClientFromProfileIfAvailable(accessContext.firmId, client);
    const attachments = await AttachmentRepository.findByClientSource(accessContext.firmId, clientId, 'client_cfs');
    const payload = mapClientResponse(hydratedClient);
    const cfsState = await clientProfileStorageService.getClientFactSheet({ firmId: accessContext.firmId, client });
    payload.clientFactSheet = cfsState.factSheet || payload.clientFactSheet || {};
    payload.cfsStorageMode = cfsState.cfsStorageMode || 'legacy_mongo';
    if (cfsState.cfsWarning) payload.cfsWarning = cfsState.cfsWarning;
    payload.clientFactSheet.attachments = attachments.map((attachment) => ({
      fileId: attachment._id,
      fileName: attachment.fileName,
      size: attachment.size || 0,
      mimeType: attachment.mimeType,
      uploadedAt: attachment.createdAt,
      uploadedByXID: attachment.createdByXID,
      uploadedByName: attachment.createdByName,
    }));

    res.json({
      success: true,
      data: payload,
    });
    logWorkflowEvent('CLIENT_DETAIL_LOAD', buildWorkflowMeta({
      req,
      workflow: 'client_detail_load',
      entity: { clientId },
      durationMs: Date.now() - startedAt,
      outcome: 'success',
    }));
  } catch (error) {
    logClientError('CLIENT_GET_ERROR', req, error, {
      clientId: req.params?.clientId || null,
    });
    logWorkflowEvent('CLIENT_DETAIL_LOAD', buildWorkflowMeta({
      req,
      workflow: 'client_detail_load',
      entity: { clientId: req.params?.clientId || null },
      durationMs: Date.now() - startedAt,
      outcome: 'failed',
      error,
    }));
    res.status(500).json({
      success: false,
      message: 'Error fetching client',
    });
  }
};

/**
 * Create a new client (Admin only)
 * POST /api/clients
 * 
 * System-owned fields (auto-generated server-side):
 * - clientId: Auto-generated (e.g., C000002)
 * - createdByXid: Set from authenticated user (req.user.xID)
 * - status: Defaults to ACTIVE
 * 
 * Business fields (required from frontend):
 * - businessName
 *
 * Optional contact fields:
 * - primaryContactNumber, businessEmail
 * 
 * Optional fields:
 * - secondaryContactNumber, PAN, GST, TAN, CIN, latitude, longitude
 */
/**
 * Lookup company details directly from MCA / Regulatory gateway
 * POST /api/clients/mca/lookup
 */
const lookupMcaEntity = async (req, res) => {
  try {
    const { cin, pan } = req.body || {};
    const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to lookup MCA details');
    if (!accessContext) return;

    const firm = await Firm.findById(accessContext.firmId).select('settings.firm').lean();
    const firmSettings = firm?.settings?.firm || null;

    const dossier = await mcaService.lookupCompany({ cin, pan, firmSettings });

    return res.json({
      success: true,
      data: dossier,
    });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    logClientError('MCA_LOOKUP_ERROR', req, error, {
      cin: req.body?.cin,
      pan: req.body?.pan,
      code: error.code,
    });
    return res.status(statusCode).json({
      success: false,
      code: error.code || 'MCA_LOOKUP_FAILED',
      message: error.message || 'Failed to fetch MCA details',
    });
  }
};

/**
 * Synchronize automated compliance deadlines for a client based on MCA past filings
 * POST /api/clients/:clientId/mca/sync-deadlines
 */
const syncClientComplianceDeadlines = async (req, res) => {
  try {
    const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to sync compliance deadlines');
    if (!accessContext) return;
    const { firmId, role } = accessContext;
    const { clientId } = req.params;

    const client = await ClientRepository.findByClientId(firmId, clientId, role, {
      logContext: buildClientLogContext(req, { model: 'Client', clientId }),
    });
    if (!client) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }

    const firm = await Firm.findById(firmId).select('settings.firm').lean();
    const firmSettings = firm?.settings?.firm || null;

    const hydrated = await hydrateClientFromProfileIfAvailable(firmId, client);
    const profile = await clientProfileStorageService.getClientProfile({ firmId, client }).catch(() => null);
    const cin = hydrated.CIN || profile?.profile?.identifiers?.cin || client.CIN || null;
    const pan = hydrated.PAN || profile?.profile?.identifiers?.pan || client.PAN || null;

    let dossier = client.mcaDossier;
    if (!dossier || !dossier.pastFilings || !dossier.pastFilings.length) {
      if (cin || pan) {
        dossier = await mcaService.lookupCompany({ cin, pan, firmSettings });
      }
    }

    if (!dossier) {
      return res.status(400).json({
        success: false,
        message: 'No MCA dossier or CIN/PAN available for this client. Please configure a CIN or PAN first.',
      });
    }

    const deadlines = mcaService.computeComplianceDeadlines({
      pastFilings: dossier.pastFilings || [],
      directors: dossier.directors || [],
      incorporationDate: dossier.incorporationDate,
      entityType: dossier.entityType || client.entityType,
    });

    const syncedDeadlines = [];
    for (const item of deadlines) {
      const dueDateObj = new Date(item.dueDate);
      const year = dueDateObj.getFullYear();
      const existing = await Task.findOne({
        firmId,
        clientId: client.clientId,
        tags: 'compliance-calendar',
        title: { $regex: new RegExp(`^${escapeRegExp(item.formName)}`, 'i') },
        dueDate: {
          $gte: new Date(year, 0, 1),
          $lte: new Date(year, 11, 31),
        },
      });

      let taskId = existing?._id?.toString() || null;
      if (!existing) {
        const created = await Task.create({
          firmId,
          title: `${item.formName}: ${item.title} (${hydrated.businessName || client.businessName})`,
          description: `Automated compliance filing obligation under ${item.basis}. Target FY: ${item.financialYear}.`,
          dueDate: dueDateObj,
          priority: 'high',
          status: 'pending',
          tags: ['compliance-calendar', 'mca-statutory', item.formName.toLowerCase()],
          clientId: client.clientId,
          clientName: hydrated.businessName || client.businessName,
          calendarEntryType: 'important_date',
        });
        taskId = created._id?.toString();
      }

      syncedDeadlines.push({
        ...item,
        isSyncedToCalendar: true,
        syncedTaskId: taskId,
      });
    }

    const rawDossier = dossier.toObject ? dossier.toObject() : dossier;
    const updatedDossier = {
      ...rawDossier,
      complianceDeadlines: syncedDeadlines,
      charges: rawDossier.charges || dossier.charges || [],
    };

    await ClientRepository.updateById(firmId, client._id, {
      $set: { mcaDossier: updatedDossier },
    });

    await logAuditEvent({
      firmId,
      actorId: req.user?._id,
      targetId: client._id,
      action: 'CLIENT_COMPLIANCE_DEADLINES_SYNCED',
      metadata: {
        clientId: client.clientId,
        businessName: hydrated.businessName || client.businessName,
        syncedCount: syncedDeadlines.length,
      },
    }).catch(() => null);

    return res.json({
      success: true,
      message: `Synchronized ${syncedDeadlines.length} compliance deadlines to the calendar.`,
      data: {
        deadlines: syncedDeadlines,
        mcaDossier: updatedDossier,
      },
    });
  } catch (error) {
    logClientError('SYNC_COMPLIANCE_DEADLINES_ERROR', req, error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to sync compliance deadlines',
    });
  }
};

const escapeAlarmHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const buildComplianceAlarmBody = ({ formName, companyName, targetDirectors = [] }) => {
  const normForm = String(formName).toUpperCase();
  if (normForm.includes('DIR-3') || normForm.includes('KYC')) {
    const dirList = targetDirectors.length > 0 ? targetDirectors.join(', ') : 'All active registered directors';
    return `Dear Stakeholder,\n\nThis is an official statutory compliance notice for ${companyName}.\nUnder Rule 12A of the Companies (Appointment and Qualification of Directors) Rules, 2014, annual DIR-3 KYC verification is due by 30th September.\n\nTarget Directors: ${dirList}\n\nFailing to complete KYC before the deadline will result in DIN deactivation and a mandatory late penalty of ₹5,000 per DIN.\n\nPlease provide required OTP verifications and updated KYC details promptly.`;
  }
  if (normForm.includes('AOC-4')) {
    return `Dear Stakeholder,\n\nThis is a statutory filing reminder for ${companyName}.\nUnder Section 137(1) of the Companies Act, 2013, Form AOC-4 (Financial Statements & Board's Report) must be filed within 30 days of the AGM.\n\nPlease provide the signed Balance Sheet, Profit & Loss statement, and Auditor's Report for e-filing.`;
  }
  if (normForm.includes('MGT-7')) {
    return `Dear Stakeholder,\n\nThis is a statutory filing reminder for ${companyName}.\nUnder Section 92(4) of the Companies Act, 2013, Form MGT-7/7A (Annual Return) must be filed within 60 days of the AGM.\n\nPlease confirm list of shareholders and share transfers during the financial year.`;
  }
  return `Dear Stakeholder,\n\nThis is a statutory compliance reminder for ${companyName} regarding mandatory MCA filing: ${formName}.\nPlease ensure necessary documentation and authorizations are signed to prevent regulatory non-compliance penalties.`;
};

const describeChannelFailure = (channel, reason) => {
  const label = channel === 'whatsapp' ? 'WhatsApp' : 'Email';
  const map = {
    NO_CLIENT_EMAIL: `${label} skipped (no client email on file)`,
    NO_CLIENT_PHONE: `${label} skipped (no client phone on file)`,
    MISSING_WHATSAPP_CREDENTIALS: `${label} skipped (WhatsApp credentials not configured)`,
    EMAIL_QUEUE_FAILED: `${label} failed to queue`,
    WHATSAPP_DISPATCH_FAILED: `${label} delivery failed`,
  };
  return map[reason] || `${label} unavailable`;
};

/**
 * Send automated statutory compliance alarm (WhatsApp & Email) for Director KYC or Annual Filings
 * POST /api/clients/:clientId/mca/send-alarm
 */
const sendClientComplianceAlarm = async (req, res) => {
  try {
    const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to send compliance alarms');
    if (!accessContext) return;
    const { firmId, role } = accessContext;
    const { clientId } = req.params;
    const {
      formName,
      channels = ['email', 'whatsapp'],
      recipientEmail,
      recipientPhone,
      customMessage,
      targetDirectors = [],
    } = req.body || {};

    const client = await ClientRepository.findByClientId(firmId, clientId, role, {
      logContext: buildClientLogContext(req, { model: 'Client', clientId }),
    });
    if (!client) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }

    const hydrated = await hydrateClientFromProfileIfAvailable(firmId, client);
    const profile = await clientProfileStorageService.getClientProfile({ firmId, client }).catch(() => null);

    const companyName = hydrated.businessName || client.businessName || 'Company';
    const emailToUse = (recipientEmail && String(recipientEmail).trim()) ||
      hydrated.businessEmail || profile?.profile?.identifiers?.email || client.businessEmail || client.clientFactSheet?.basicInfo?.email || null;
    const phoneToUse = (recipientPhone && String(recipientPhone).trim()) ||
      hydrated.primaryContactNumber || profile?.profile?.identifiers?.phone || client.primaryContactNumber || client.clientFactSheet?.basicInfo?.phone || null;

    const defaultSubject = `[Statutory Alarm] Compliance Filing Reminder: ${formName} for ${companyName}`;
    const finalMessage = customMessage
      ? String(customMessage).trim()
      : buildComplianceAlarmBody({ formName, companyName, targetDirectors });
    const htmlMessage = `<div style="font-family: Arial, sans-serif; line-height: 1.5; color: #0f172a;"><p style="margin: 0 0 12px;"><strong>${escapeAlarmHtml(defaultSubject)}</strong></p><p style="margin: 0;">${escapeAlarmHtml(finalMessage).replace(/\n/g, '<br/>')}</p></div>`;

    const results = {
      emailSent: false,
      whatsappSent: false,
      channelsUsed: [],
      channelErrors: [],
    };

    if (channels.includes('email')) {
      if (!emailToUse) {
        results.channelErrors.push({ channel: 'email', reason: 'NO_CLIENT_EMAIL' });
      } else {
        try {
          await sendEmail({
            to: emailToUse,
            subject: defaultSubject,
            text: finalMessage,
            html: htmlMessage,
          }, req);
          results.emailSent = true;
          results.channelsUsed.push('email');
          results.recipientEmail = emailToUse;
        } catch (mailErr) {
          logClientError('COMPLIANCE_ALARM_EMAIL_FAIL', req, mailErr);
          results.channelErrors.push({
            channel: 'email',
            reason: 'EMAIL_QUEUE_FAILED',
            detail: mailErr?.message || 'Failed to enqueue email',
          });
        }
      }
    }

    if (channels.includes('whatsapp')) {
      if (!phoneToUse) {
        results.channelErrors.push({ channel: 'whatsapp', reason: 'NO_CLIENT_PHONE' });
      } else {
        const waText = `*Compliance Reminder: ${formName}*\n\n${finalMessage}`;
        const waResult = await sendWhatsAppMessage({ to: phoneToUse, text: waText });
        if (waResult?.success) {
          results.whatsappSent = true;
          results.channelsUsed.push('whatsapp');
          results.recipientPhone = phoneToUse;
        } else {
          results.channelErrors.push({
            channel: 'whatsapp',
            reason: waResult?.reason || 'WHATSAPP_DISPATCH_FAILED',
            detail: waResult?.error || null,
          });
        }
      }
    }

    const failureNotes = results.channelErrors.map((entry) => describeChannelFailure(entry.channel, entry.reason));
    if (results.channelsUsed.length === 0) {
      const hasTransportFailure = results.channelErrors.some(
        (entry) => entry.reason === 'EMAIL_QUEUE_FAILED' || entry.reason === 'WHATSAPP_DISPATCH_FAILED'
      );
      return res.status(hasTransportFailure ? 502 : 422).json({
        success: false,
        message: `Unable to send compliance alert for ${formName}: ${failureNotes.join('; ')}.`,
        data: {
          clientId: client.clientId,
          companyName,
          formName,
          channelsDispatched: [],
          emailSent: false,
          whatsappSent: false,
          recipientEmail: null,
          recipientPhone: null,
          channelErrors: results.channelErrors,
        },
      });
    }

    await logAuditEvent({
      firmId,
      actorId: req.user?._id,
      targetId: client._id,
      action: 'CLIENT_COMPLIANCE_ALARM_DISPATCHED',
      metadata: {
        clientId: client.clientId,
        companyName,
        formName,
        channels: results.channelsUsed,
        channelErrors: results.channelErrors,
        recipientEmail: results.recipientEmail,
        recipientPhone: results.recipientPhone,
      },
    }).catch(() => null);

    const deliveredParts = [];
    if (results.emailSent) deliveredParts.push(`queued via email (${results.recipientEmail})`);
    if (results.whatsappSent) deliveredParts.push(`sent via WhatsApp (${results.recipientPhone})`);

    const partial = results.channelErrors.length > 0;
    const summaryMessage = partial
      ? `Compliance alert for ${formName} ${deliveredParts.join(' and ')}. ${failureNotes.join('; ')}.`
      : `Compliance alert for ${formName} ${deliveredParts.join(' and ')}.`;

    return res.json({
      success: true,
      partial,
      message: summaryMessage,
      data: {
        clientId: client.clientId,
        companyName,
        formName,
        channelsDispatched: results.channelsUsed,
        emailSent: results.emailSent,
        whatsappSent: results.whatsappSent,
        recipientEmail: results.recipientEmail || null,
        recipientPhone: results.recipientPhone || null,
        channelErrors: results.channelErrors,
        message: finalMessage,
      },
    });
  } catch (error) {
    logClientError('SEND_COMPLIANCE_ALARM_ERROR', req, error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to dispatch compliance alarm',
    });
  }
};

const createClient = async (req, res) => {
  try {
    const allowedFields = [
      'businessName',
      'businessAddress',
      'businessEmail',
      'primaryContactNumber',
      'businessContactNumber',
      'secondaryContactNumber',
      'PAN',
      'TAN',
      'GST',
      'CIN',
      'city',
      'state',
      'pincode',
      'contactPersonName',
      'contactPersonDesignation',
      'contactPersonPhoneNumber',
      'contactPersonEmailAddress',
      'contactPersonEmail',
      'contactPersonPhone',
      'contactPersonNumber',
      'mcaDossier',
    ];
    
    let sanitizedBody;
    try {
      sanitizedBody = enforceAllowedFields(
        sanitizePayload(req.body),
        ['latitude', 'longitude', 'businessPhone'],
        allowedFields,
        'client payload'
      );
    } catch (validationErr) {
      if (validationErr instanceof PayloadValidationError) {
        return res.status(400).json({
          success: false,
          message: validationErr.message,
        });
      }
      throw validationErr;
    }
    
    // STEP 5: Extract and validate required business fields
    const {
      businessName,
      primaryContactNumber,
      businessContactNumber,
      businessEmail,
      businessAddress,
      secondaryContactNumber,
      PAN,
      GST,
      TAN,
      CIN,
      contactPersonName,
      contactPersonDesignation,
      contactPersonPhoneNumber,
      contactPersonEmailAddress,
      contactPersonEmail,
      contactPersonPhone,
      contactPersonNumber,
    } = sanitizedBody;
    const resolvedContactPersonEmail = contactPersonEmailAddress ?? contactPersonEmail;
    const resolvedBusinessContactNumber = primaryContactNumber ?? businessContactNumber;
    const resolvedContactPersonPhone = contactPersonPhoneNumber ?? contactPersonPhone ?? contactPersonNumber;
    
    // Validate required business fields
    if (!businessName || !businessName.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Business name is required',
      });
    }
    
    
    // STEP 6: Get creator xID and firmId from authenticated user (server-side only)
    const createdByXid = req.user?.xID;
    const userFirmId = req.user?.firmId;
    
    if (!createdByXid) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required - user xID not found',
      });
    }
    
    // Ensure user has a firmId (required for creating clients)
    if (!userFirmId) {
      return res.status(403).json({
        success: false,
        message: 'User must belong to a firm to create clients',
      });
    }

    // All active 1-year Pilot firms get unlimited clients; enforce 5-client limit only after pilot term expires.
    try {
      const firmDoc = await Firm.findById(userFirmId).select('plan billingStatus subscriptionExpiresAt maxUsers').lean();
      if (
        firmDoc
        && String(firmDoc.plan || 'pilot').toLowerCase() === 'pilot'
        && !isFirmUnlimitedPilot(firmDoc)
        && !isFirmGrantUnexpired(firmDoc)
      ) {
        const activeCount = await ClientRepository.count(userFirmId, {
          isActive: true,
          isSystemClient: { $ne: true },
          isDefaultClient: { $ne: true },
        });
        if (activeCount >= 5) {
          return res.status(403).json({
            success: false,
            code: 'PILOT_CLIENT_LIMIT_REACHED',
            message: 'You have reached the 5-client limit on the Free Sandbox Pilot. Paid plans are coming soon — contact support to request a pilot capacity upgrade.',
          });
        }
      }
    } catch (_planCheckErr) {
      // Non-blocking fallback
    }
    
    // STEP 7-9: Perform transactional writes only
    const client = await executeWrite(req, async () => {
      const clientId = await generateNextClientId(userFirmId);

      return ClientRepository.create({
        // System-generated ID (NEVER from client)
        clientId,
        // System-owned fields (injected server-side only, NEVER from client)
        firmId: userFirmId,
        createdByXid,
        createdBy: req.user?.email ? req.user.email.trim().toLowerCase() : undefined,
        isSystemClient: false,
        isActive: true,
        status: CANONICAL_CLIENT_STATUSES.ACTIVE,
        previousBusinessNames: [],
        mcaDossier: sanitizedBody.mcaDossier || undefined,
      }, req.user?.role);
    });

    await incrementTenantMetric(userFirmId, 'clients').catch(() => null);

    await persistClientProfileOrRollback({
      firmId: userFirmId,
      client,
      actorXID: createdByXid,
      profileInput: {
        legalName: businessName.trim(),
        businessAddress: businessAddress ? businessAddress.trim() : null,
        businessEmail: (typeof businessEmail === 'string' && businessEmail.trim()) ? businessEmail.trim().toLowerCase() : null,
        primaryContactNumber: (typeof primaryContactNumber === 'string' && primaryContactNumber.trim()) ? primaryContactNumber.trim() : ((typeof resolvedBusinessContactNumber === 'string' && resolvedBusinessContactNumber.trim()) ? resolvedBusinessContactNumber.trim() : null),
        secondaryContactNumber: secondaryContactNumber ? secondaryContactNumber.trim() : null,
        PAN: PAN ? PAN.trim().toUpperCase() : null,
        GST: GST ? GST.trim().toUpperCase() : null,
        TAN: TAN ? TAN.trim().toUpperCase() : null,
        CIN: CIN ? CIN.trim().toUpperCase() : null,
        contactPersonName: contactPersonName ? contactPersonName.trim() : null,
        contactPersonDesignation: contactPersonDesignation ? contactPersonDesignation.trim() : null,
        contactPersonPhoneNumber: resolvedContactPersonPhone ? resolvedContactPersonPhone.trim() : null,
        contactPersonEmailAddress: resolvedContactPersonEmail ? resolvedContactPersonEmail.trim().toLowerCase() : null,
      },
    });

    log.info('CLIENT_CREATED', buildClientLogContext(req, {
      clientId: client.clientId,
      clientMongoId: client._id,
    }));

    try {
      await setupClientStorage({
        req,
        userFirmId,
        clientId: client.clientId,
        clientMongoId: client._id,
      });
    } catch (storageError) {
      logClientWarn('CLIENT_STORAGE_SETUP_FAILED', req, {
        clientId: client.clientId,
        clientMongoId: client._id,
        reason: storageError.message,
      });
    }

    const createdClient = await ClientRepository.findByClientId(userFirmId, client.clientId, req.user?.role, {
      logContext: buildClientLogContext(req, { model: 'Client', clientId: client.clientId }),
    });

    await logAuditEvent({
      firmId: userFirmId,
      actorId: req.user?._id,
      targetId: client._id,
      action: 'CLIENT_CREATED',
      metadata: {
        clientId: client.clientId,
        businessName: client.businessName,
      },
    });

    const hydratedCreatedClient = await hydrateClientFromProfileIfAvailable(userFirmId, createdClient || client);
    return res.status(201).json({
      success: true,
      data: mapClientResponse(hydratedCreatedClient),
      message: 'Client created successfully',
    });
  } catch (error) {
    logClientError('CLIENT_CREATE_ERROR', req, error, {
      validationErrors: error.errors || null,
    });
    
    res.status(400).json({
      success: false,
      message: 'Error creating client',
      ...(error.errors && { validationErrors: error.errors }),
    });
  }
};

/**
 * Update client (Admin only)
 * PUT /api/clients/:clientId
 * 
 * Admin-managed editable fields include core business details,
 * tax identifiers (PAN/TAN/CIN/GST), and contact person details.
 *
 * Immutable/system fields (clientId, firmId, createdByXid, system flags)
 * remain server-controlled.
 */
const updateClient = async (req, res) => {
  try {
    const { clientId } = req.params;
    const {
      businessEmail,
      primaryContactNumber,
      businessContactNumber,
      secondaryContactNumber,
      businessName,
      businessAddress,
      PAN,
      TAN,
      CIN,
      GST,
      contactPersonName,
      contactPersonDesignation,
      contactPersonPhoneNumber,
      contactPersonEmailAddress,
      contactPersonEmail,
      contactPersonPhone,
      contactPersonNumber,
    } = req.body;
    const resolvedBusinessContactNumber = primaryContactNumber ?? businessContactNumber;
    const resolvedContactPersonEmail = contactPersonEmailAddress ?? contactPersonEmail;
    const resolvedContactPersonPhone = contactPersonPhoneNumber ?? contactPersonPhone ?? contactPersonNumber;
    
    // Get firmId from authenticated user for query scoping
    const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to update clients');
    if (!accessContext) return;
    const client = await ClientRepository.findByClientId(accessContext.firmId, clientId, accessContext.role, {
      logContext: buildClientLogContext(req, { model: 'Client', clientId }),
    });
    
    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }
    
    await clientProfileStorageService.updateClientProfile({
      firmId: accessContext.firmId,
      client,
      actorXID: req.user?.xID || 'SYSTEM',
      partialProfileInput: {
        legalName: businessName !== undefined ? String(businessName).trim() : undefined,
        businessAddress: businessAddress !== undefined ? String(businessAddress).trim() : undefined,
        businessEmail: businessEmail !== undefined ? String(businessEmail).trim().toLowerCase() : undefined,
        primaryContactNumber: resolvedBusinessContactNumber !== undefined ? String(resolvedBusinessContactNumber).trim() : undefined,
        secondaryContactNumber: secondaryContactNumber !== undefined ? (secondaryContactNumber ? String(secondaryContactNumber).trim() : null) : undefined,
        PAN: PAN !== undefined ? (PAN ? String(PAN).trim().toUpperCase() : null) : undefined,
        TAN: TAN !== undefined ? (TAN ? String(TAN).trim().toUpperCase() : null) : undefined,
        CIN: CIN !== undefined ? (CIN ? String(CIN).trim().toUpperCase() : null) : undefined,
        GST: GST !== undefined ? (GST ? String(GST).trim().toUpperCase() : null) : undefined,
        contactPersonName: contactPersonName !== undefined ? (contactPersonName ? String(contactPersonName).trim() : null) : undefined,
        contactPersonDesignation: contactPersonDesignation !== undefined ? (contactPersonDesignation ? String(contactPersonDesignation).trim() : null) : undefined,
        contactPersonPhoneNumber: resolvedContactPersonPhone !== undefined ? (resolvedContactPersonPhone ? String(resolvedContactPersonPhone).trim() : null) : undefined,
        contactPersonEmailAddress: resolvedContactPersonEmail !== undefined ? (resolvedContactPersonEmail ? String(resolvedContactPersonEmail).trim().toLowerCase() : null) : undefined,
      },
    });

    if (req.body.mcaDossier) {
      await ClientRepository.updateById(accessContext.firmId, client._id, {
        $set: { mcaDossier: req.body.mcaDossier },
      });
      client.mcaDossier = req.body.mcaDossier;
    }
    const hydrated = await hydrateClientFromProfileIfAvailable(accessContext.firmId, client);
    
    await logAuditEvent({
      firmId: accessContext.firmId,
      actorId: req.user?._id,
      targetId: client._id,
      action: 'CLIENT_UPDATED',
      metadata: {
        clientId: client.clientId,
        businessName: client.businessName,
      },
    });

    res.json({
      success: true,
      data: mapClientResponse(hydrated),
      message: 'Client updated successfully',
    });
  } catch (error) {
    logClientError('CLIENT_UPDATE_ERROR', req, error, {
      clientId: req.params?.clientId || null,
    });
    res.status(400).json({
      success: false,
      message: 'Error updating client',
      error: "Internal server error",
    });
  }
};

const sendClientStatusOtp = async (req, res) => {
  try {
    const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to update clients');
    if (!accessContext) return;
    const { clientId } = req.params;

    const client = await ClientRepository.findByClientId(accessContext.firmId, clientId, accessContext.role, {
      logContext: buildClientLogContext(req, { model: 'Client', clientId }),
    });

    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }

    const otpIdentifier = String(req.user?.primary_email || req.user?.email || req.user?.xID || '').trim();
    if (!otpIdentifier) {
      return res.status(400).json({
        success: false,
        message: 'Signed-in user contact is required for OTP verification.',
      });
    }

    const result = await sendCentralOtp({
      identifier: otpIdentifier,
      purpose: CLIENT_STATUS_OTP_PURPOSE,
    });

    await logAuthEvent({
      actionType: 'OTP_SENT',
      firmId: accessContext.firmId,
      userId: req.user?._id || null,
      xID: req.user?.xID || 'UNKNOWN',
      performedBy: req.user?.xID || 'UNKNOWN',
      description: `OTP sent for client status change authorization on ${client.businessName || client.clientId}`,
      req,
      metadata: {
        eventType: 'OTP_SENT',
        purpose: CLIENT_STATUS_OTP_PURPOSE,
        clientId,
        target: 'client_status_change',
      },
    });

    return res.status(202).json({
      success: true,
      message: 'OTP sent successfully to your registered email.',
      data: result,
    });
  } catch (error) {
    const statusCode = error.message === 'OTP_RATE_LIMITED' ? 429 : 400;
    return res.status(statusCode).json({
      success: false,
      message: error.message === 'OTP_RATE_LIMITED' ? 'Please wait before requesting another OTP.' : 'Error sending OTP.',
    });
  }
};

const verifyClientStatusOtp = async (req, res) => {
  try {
    const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to update clients');
    if (!accessContext) return;
    const { clientId } = req.params;
    const { otp } = req.body;

    const client = await ClientRepository.findByClientId(accessContext.firmId, clientId, accessContext.role, {
      logContext: buildClientLogContext(req, { model: 'Client', clientId }),
    });

    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }

    const identifier = String(req.user?.primary_email || req.user?.email || req.user?.xID || '').trim();
    if (!identifier) {
      return res.status(400).json({
        success: false,
        message: 'Signed-in user contact is required for OTP verification.',
      });
    }
    const result = await verifyCentralOtp({
      identifier,
      code: String(otp || '').trim(),
      purpose: CLIENT_STATUS_OTP_PURPOSE,
    });

    await logAuthEvent({
      actionType: 'OTP_VERIFIED',
      firmId: accessContext.firmId,
      userId: req.user?._id || null,
      xID: req.user?.xID || 'UNKNOWN',
      performedBy: req.user?.xID || 'UNKNOWN',
      description: `OTP verified for client status change authorization on ${client.businessName || client.clientId}`,
      req,
      metadata: {
        eventType: 'OTP_VERIFIED',
        purpose: CLIENT_STATUS_OTP_PURPOSE,
        clientId,
        target: 'client_status_change',
      },
    });

    return res.json({
      success: true,
      message: 'OTP verified successfully.',
      data: result,
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message === 'OTP_INVALID'
        ? 'Invalid OTP code. Please try again.'
        : error.message === 'OTP_EXPIRED'
          ? 'OTP has expired. Please request a new code.'
          : error.message === 'OTP_ATTEMPTS_EXCEEDED'
            ? 'Too many invalid attempts. Please request a new OTP.'
            : 'OTP verification failed. Please try again.',
    });
  }
};

/**
 * Enable/disable client (Admin only)
 * PATCH /api/clients/:clientId/status
 * 
 * Disabled clients cannot be used for new cases
 * System client (C000001) cannot be disabled
 */
const toggleClientStatus = async (req, res) => {
  try {
    const { clientId } = req.params;
    const { isActive } = req.body;
    
    if (typeof isActive !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'isActive field is required (boolean)',
      });
    }
    
    // Get firmId from authenticated user for query scoping
    const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to update clients');
    if (!accessContext) return;
    const client = await ClientRepository.findByClientId(accessContext.firmId, clientId, accessContext.role, {
      logContext: buildClientLogContext(req, { model: 'Client', clientId }),
    });
    
    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }

    // PROTECTION: Prevent deactivation of system/internal/default clients
    // Check multiple flags to ensure the organization's root client is protected
    const isProtectedClient = client.isDefaultClient === true || client.isSystemClient === true;
    
    if (isProtectedClient && !isActive) {
      logClientWarn('CLIENT_PROTECTION', req, {
        clientId,
        isActive,
        message: 'Attempt to deactivate protected client',
      });
      
      return res.status(403).json({
        success: false,
        message: 'Default client cannot be deactivated.',
      });
    }

    if (!await ensureClientStatusOtpVerification(req, res)) return;
    
    const previousStatus = client.status;
    const previousIsActive = client.isActive;
    client.isActive = isActive;
    client.status = isActive ? CANONICAL_CLIENT_STATUSES.ACTIVE : CANONICAL_CLIENT_STATUSES.INACTIVE;
    await client.save();

    await logAuthEvent({
      actionType: 'ClientStatusChanged',
      firmId: accessContext.firmId,
      userId: req.user?._id || null,
      xID: req.user?.xID || 'UNKNOWN',
      performedBy: req.user?.xID || 'UNKNOWN',
      description: `Client ${client.businessName || client.clientId} ${isActive ? 'activated' : 'deactivated'}`,
      req,
      metadata: {
        clientId,
        clientName: client.businessName || null,
        previousStatus,
        nextStatus: client.status,
        previousIsActive,
        nextIsActive: client.isActive,
      },
    });

    await logAuditEvent({
      firmId: accessContext.firmId,
      actorId: req.user?._id,
      targetId: client._id,
      action: isActive ? 'CLIENT_ACTIVATED' : 'CLIENT_DEACTIVATED',
      metadata: {
        clientId,
        businessName: client.businessName,
        isActive,
      },
    });
    
    log.info(`[CLIENT_STATUS] Client ${clientId} ${isActive ? 'activated' : 'deactivated'} by ${req.user?.xID}`);
    
    res.json({
      success: true,
      data: mapClientResponse(client),
      message: `Client ${isActive ? 'activated' : 'deactivated'} successfully`,
    });
  } catch (error) {
    logClientError('CLIENT_STATUS_UPDATE_ERROR', req, error, {
      clientId: req.params?.clientId || null,
      requestedIsActive: req.body?.isActive,
    });
    res.status(400).json({
      success: false,
      message: 'Error updating client status',
      error: "Internal server error",
    });
  }
};

/**
 * Change client legal name (Admin only)
 * POST /api/clients/:clientId/change-name
 * 
 * This is the ONLY way to change a client's business name after creation.
 * Requires:
 * - newBusinessName: The new legal name
 * - reason: Explanation for the name change (required for audit compliance)
 * 
 * The old name is automatically archived in previousBusinessNames array
 * with metadata about when, who, and why the change was made.
 */
const changeLegalName = async (req, res) => {
  try {
    const { clientId } = req.params;
    const { newBusinessName, reason } = req.body;
    
    // Validate inputs
    if (!newBusinessName || !newBusinessName.trim()) {
      return res.status(400).json({
        success: false,
        message: 'New business name is required',
      });
    }
    
    if (!reason || !reason.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Reason for name change is required for audit compliance',
      });
    }
    
    // Get firmId from authenticated user for query scoping
    const accessContext = getClientAccessContext(req, res, 'User must belong to a firm to update clients');
    if (!accessContext) return;
    const client = await ClientRepository.findByClientId(accessContext.firmId, clientId, accessContext.role, {
      logContext: buildClientLogContext(req, { model: 'Client', clientId }),
    });
    
    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }
    
    // Prevent editing system client
    if (client.isSystemClient) {
      return res.status(403).json({
        success: false,
        message: 'System client name cannot be changed',
      });
    }
    
    // Get user xID for audit trail
    const changedByXid = req.user?.xID;
    if (!changedByXid) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required - user xID not found',
      });
    }
    
    // Archive current name in history
    const oldName = client.businessName;
    if (!client.previousBusinessNames) {
      client.previousBusinessNames = [];
    }
    
    client.previousBusinessNames.push({
      name: oldName,
      changedOn: new Date(),
      changedByXid: changedByXid,
      reason: reason.trim(),
    });
    
    // Update to new name
    client.businessName = newBusinessName.trim();
    
    await client.save();
    
    res.json({
      success: true,
      data: mapClientResponse(client),
      message: 'Client legal name changed successfully',
      nameChangeHistory: {
        oldName,
        newName: newBusinessName.trim(),
        changedBy: changedByXid,
        changedOn: new Date(),
        reason: reason.trim(),
      },
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: 'Error changing client legal name',
      error: "Internal server error",
    });
  }
};

/**
 * Update Client Fact Sheet (Admin Only)
 * PUT /api/clients/:clientId/fact-sheet
 * 
 * Allows admin to update description and notes for client fact sheet
 * Files are managed via separate endpoints
 */
const updateClientFactSheet = async (req, res) => {
  const startedAt = Date.now();
  try {
    const { clientId } = req.params;
    const { description, notes, basicInfo } = req.body;
    
    // Get firmId from authenticated user
    const userFirmId = req.user?.firmId;
    const performedByXID = req.user?.xID;
    
    if (!userFirmId) {
      return res.status(403).json({
        success: false,
        message: 'User must belong to a firm to update clients',
      });
    }
    
    if (!performedByXID) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required - user xID not found',
      });
    }
    
    // Find client with firmId scoping
    const client = await ClientRepository.findByClientId(userFirmId, clientId, req.user?.role);
    
    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }
    
    const cfsState = await clientProfileStorageService.getClientFactSheet({ firmId: userFirmId, client });
    const existingFactSheet = cfsState?.factSheet || {};
    const isCreation = !existingFactSheet?._initialized;

    const nextFactSheet = {
      ...existingFactSheet,
      ...(description !== undefined ? { description } : {}),
      ...(notes !== undefined ? { notes } : {}),
      updatedAt: new Date(),
      _initialized: true,
    };

    if (basicInfo && typeof basicInfo === 'object') {
      nextFactSheet.basicInfo = {
        clientName: basicInfo.clientName ?? nextFactSheet.basicInfo?.clientName ?? client.businessName,
        entityType: basicInfo.entityType ?? nextFactSheet.basicInfo?.entityType ?? '',
        PAN: basicInfo.PAN ?? nextFactSheet.basicInfo?.PAN ?? '',
        CIN: basicInfo.CIN ?? nextFactSheet.basicInfo?.CIN ?? '',
        GSTIN: basicInfo.GSTIN ?? nextFactSheet.basicInfo?.GSTIN ?? '',
        address: basicInfo.address ?? nextFactSheet.basicInfo?.address ?? '',
        contactPerson: basicInfo.contactPerson ?? nextFactSheet.basicInfo?.contactPerson ?? '',
        email: basicInfo.email ?? nextFactSheet.basicInfo?.email ?? client.businessEmail ?? '',
        phone: basicInfo.phone ?? nextFactSheet.basicInfo?.phone ?? client.primaryContactNumber ?? '',
      };
    }

    await clientProfileStorageService.updateClientFactSheet({ firmId: userFirmId, client, actorXID: performedByXID, factSheet: nextFactSheet });
    
    // Log audit event
    if (isCreation) {
      await logFactSheetCreated({
        clientId,
        firmId: userFirmId,
        performedByXID,
        metadata: {
          hasDescription: !!description,
          hasNotes: !!notes,
        },
      });
    } else {
      await logFactSheetUpdated({
        clientId,
        firmId: userFirmId,
        performedByXID,
        metadata: {
          updatedDescription: description !== undefined,
          updatedNotes: notes !== undefined,
          updatedBasicInfo: !!basicInfo,
        },
      });
    }
    await logClientFactSheetAction({
      clientId,
      firmId: userFirmId,
      actionType: 'CLIENT_CFS_UPDATED',
      description: `Client Fact Sheet updated for ${client.businessName}`,
      performedByXID,
      metadata: { navigateTo: `/clients/${clientId}/cfs` },
      req,
    });
    
    res.json({
      success: true,
      data: nextFactSheet,
      cfsStorageMode: 'cloud_first',
      message: 'Client Fact Sheet updated successfully',
    });
    logWorkflowEvent('CLIENT_FACT_SHEET_MUTATION', buildWorkflowMeta({
      req,
      workflow: 'client_fact_sheet_update',
      entity: { clientId },
      durationMs: Date.now() - startedAt,
      outcome: 'success',
    }));
  } catch (error) {
    logWorkflowEvent('CLIENT_FACT_SHEET_MUTATION', buildWorkflowMeta({
      req,
      workflow: 'client_fact_sheet_update',
      entity: { clientId: req.params?.clientId || null },
      durationMs: Date.now() - startedAt,
      outcome: 'failed',
      error,
    }));
    log.error('Error updating client fact sheet:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating client fact sheet',
      error: "Internal server error",
    });
  }
};

/**
 * Upload file to Client Fact Sheet (Admin Only)
 * POST /api/clients/:clientId/fact-sheet/files
 * 
 * Requires multer middleware for file upload
 */
const uploadFactSheetFile = async (req, res) => {
  if (!directUploadService.isDirectUploadsEnabled()) {
    return res.status(503).json({
      success: false,
      code: 'DIRECT_UPLOADS_DISABLED',
      message: 'File uploads are temporarily unavailable',
    });
  }
  return res.status(410).json({
    success: false,
    message: 'Legacy multipart upload is deprecated. Use upload intent/finalize endpoints.',
  });
};

const createClientCFSUploadIntent = async (req, res, next) => {
  const startedAt = Date.now();
  try {
    if (areFileUploadsDisabled()) {
      return res.status(503).json({
        success: false,
        message: 'File uploads are temporarily disabled',
      });
    }
    const { clientId } = req.params;
    const {
      fileName,
      mimeType,
      size,
      description = 'Client Fact Sheet attachment',
      fileType = 'documents',
      checksum,
    } = req.body || {};
    const userFirmId = String(req.user?.firmId || '');
    if (!userFirmId || !req.user?.xID) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    const intent = await directUploadService.createIntent({
      firmId: userFirmId,
      clientId,
      source: 'client_cfs',
      fileName,
      mimeType,
      size,
      description,
      role: req.user?.role,
      user: req.user,
      fileType,
      checksum,
    });
    logWorkflowEvent('CLIENT_CFS_UPLOAD_INTENT', buildWorkflowMeta({
      req,
      workflow: 'client_cfs_upload_intent',
      entity: { clientId, uploadId: intent.uploadId },
      provider: intent.provider,
      providerMode: intent.providerMode,
      durationMs: Date.now() - startedAt,
      outcome: 'success',
    }));
    return res.status(201).json({ success: true, data: intent });
  } catch (error) {
    logWorkflowEvent('CLIENT_CFS_UPLOAD_INTENT', buildWorkflowMeta({
      req,
      workflow: 'client_cfs_upload_intent',
      entity: { clientId: req.params?.clientId || null },
      durationMs: Date.now() - startedAt,
      outcome: 'failed',
      error,
    }));
    const status = error?.status || 500;
    if (error?.code === 'STRICT_STORAGE_UNAVAILABLE') {
      return res.status(error?.status || 503).json({ success: false, ...(error.payload || { error: 'strict_storage_unavailable', message: 'Firm-owned storage is required for this workspace.' }) });
    }
    if (error?.code === 'STORAGE_NOT_AVAILABLE') {
      return res.status(status).json({
        success: false,
        code: 'STORAGE_NOT_AVAILABLE',
        message: 'Client fact sheet storage is not available right now. Please try again or check Storage Settings.',
      });
    }
    if (typeof next === 'function' && error?.forwardToExpress === true) {
      return next(error);
    }
    return res.status(status).json({
      success: false,
      code: error.code || 'CLIENT_UPLOAD_INTENT_FAILED',
      message: 'Unable to create client fact sheet upload intent',
    });
  }
};

/**
 * Delete file from Client Fact Sheet (Admin Only)
 * DELETE /api/clients/:clientId/fact-sheet/files/:fileId
 */
const deleteFactSheetFile = async (req, res) => {
  try {
    const { clientId, fileId } = req.params;
    
    // Get firmId and xID from authenticated user
    const userFirmId = req.user?.firmId;
    const performedByXID = req.user?.xID;
    
    if (!userFirmId || !performedByXID) {
      return res.status(403).json({
        success: false,
        message: 'Authentication required',
      });
    }
    
    const deletedAttachment = await cfsDriveService.deleteClientCFSFile(clientId, fileId, userFirmId, {
      req,
      reason: req.body?.reason || 'Client Fact Sheet delete',
    });

    const client = await ClientRepository.findByClientId(userFirmId, clientId, req.user?.role);
    if (client) {
      const existingProfile = await clientProfileStorageService.getClientProfile({ firmId: userFirmId, client });
      const factSheet = existingProfile?.profile?.factSheet || {};
      await clientProfileStorageService.updateClientProfile({
        firmId: userFirmId,
        client,
        actorXID: req.user?.xID || 'SYSTEM',
        partialProfileInput: { clientFactSheet: { ...factSheet, updatedAt: new Date() } },
      });
    }
    
    // Log audit event
    await logFactSheetFileRemoved({
      clientId,
      firmId: userFirmId,
      performedByXID,
      fileName: deletedAttachment.fileName,
      metadata: {
        fileId,
      },
    });
    
    res.json({
      success: true,
      message: 'File deleted successfully',
    });
  } catch (error) {
    log.error('Error deleting fact sheet file:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting file',
      error: "Internal server error",
    });
  }
};

/**
 * Upload file to Client CFS (Admin only)
 * POST /api/clients/:clientId/cfs/files
 * 
 * Uploads a file to the client's CFS (Client File System) in Google Drive
 * Only admins can upload to client CFS
 * Files are stored in Google Drive and referenced via Attachment model
 */
const uploadClientCFSFile = async (req, res) => {
  if (!directUploadService.isDirectUploadsEnabled()) {
    return res.status(503).json({
      success: false,
      code: 'DIRECT_UPLOADS_DISABLED',
      message: 'File uploads are temporarily unavailable',
    });
  }
  return res.status(410).json({
    success: false,
    message: 'Legacy multipart upload is deprecated. Use upload intent/finalize endpoints.',
  });
};

const finalizeClientCFSUpload = async (req, res) => {
  const startedAt = Date.now();
  try {
    const { clientId } = req.params;
    const { uploadId, completion = {}, checksum } = req.body || {};
    const userFirmId = String(req.user?.firmId || '');
    const userXID = req.user?.xID;
    if (!userFirmId || !userXID) return res.status(401).json({ success: false, message: 'Authentication required' });

    const attachment = await directUploadService.finalizeIntent({
      uploadId,
      completion,
      checksum,
      firmId: userFirmId,
      user: req.user,
    });

    const client = await ClientRepository.findByClientId(userFirmId, clientId, req.user?.role);
    if (client) {
      const existingProfile = await clientProfileStorageService.getClientProfile({ firmId: userFirmId, client });
      const factSheet = existingProfile?.profile?.factSheet || {};
      await clientProfileStorageService.updateClientProfile({
        firmId: userFirmId,
        client,
        actorXID: userXID,
        partialProfileInput: { clientFactSheet: { ...factSheet, updatedAt: new Date() } },
      });
    }

    await logFactSheetFileAdded({
      clientId,
      firmId: userFirmId,
      performedByXID: userXID,
      fileName: attachment.fileName,
      metadata: { fileId: String(attachment._id), mimeType: attachment.mimeType, fileSize: attachment.size },
    });
    logWorkflowEvent('CLIENT_CFS_UPLOAD_FINALIZE', buildWorkflowMeta({
      req,
      workflow: 'client_cfs_upload_finalize',
      entity: { clientId, uploadId },
      provider: attachment.storageProvider || null,
      durationMs: Date.now() - startedAt,
      outcome: 'success',
    }));

    return res.status(201).json({
      success: true,
      data: attachment,
      message: 'File uploaded successfully',
    });
  } catch (error) {
    logWorkflowEvent('CLIENT_CFS_UPLOAD_FINALIZE', buildWorkflowMeta({
      req,
      workflow: 'client_cfs_upload_finalize',
      entity: { clientId: req.params?.clientId || null, uploadId: req.body?.uploadId || null },
      durationMs: Date.now() - startedAt,
      outcome: 'failed',
      error,
    }));
    log.error('Error finalizing client CFS upload:', error);
    res.status(error.status || 500).json({
      success: false,
      code: error.code || 'CLIENT_CFS_UPLOAD_FINALIZE_FAILED',
      message: 'Error finalizing client CFS upload',
      error: "Internal server error",
    });
  }
};

/**
 * List Client CFS files (Admin and case users)
 * GET /api/clients/:clientId/cfs/files
 * 
 * Lists all files in the client's CFS
 * Accessible by admins and users with access to cases for this client
 */
const listClientCFSFiles = async (req, res) => {
  try {
    const { clientId } = req.params;
    const userFirmId = req.user?.firmId;

    if (!userFirmId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
    }

    // Validate client exists and user has access
    const client = await ClientRepository.findByClientId(userFirmId, clientId, req.user?.role);

    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found or access denied',
      });
    }

    const attachments = await AttachmentRepository.findByClientSource(userFirmId, clientId, 'client_cfs');

    res.json({
      success: true,
      data: attachments.map(att => ({
        attachmentId: att._id,
        fileName: att.fileName,
        size: att.size,
        mimeType: att.mimeType,
        description: att.description,
        createdAt: att.createdAt,
        createdByXID: att.createdByXID,
        createdByName: att.createdByName,
      })),
    });
  } catch (error) {
    log.error('Error listing client CFS files:', error);
    res.status(500).json({
      success: false,
      message: 'Error listing client CFS files',
      error: "Internal server error",
    });
  }
};

/**
 * Delete file from Client CFS (Admin only)
 * DELETE /api/clients/:clientId/cfs/files/:attachmentId
 * 
 * Deletes a file from the client's CFS
 * Only admins can delete from client CFS
 */
const deleteClientCFSFile = async (req, res) => {
  try {
    const { clientId, attachmentId } = req.params;
    const userFirmId = req.user?.firmId;

    if (!userFirmId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
    }

    // Validate client exists
    const client = await ClientRepository.findByClientId(userFirmId, clientId, req.user?.role);

    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found or access denied',
      });
    }

    await cfsDriveService.deleteClientCFSFile(clientId, attachmentId, userFirmId, {
      req,
      reason: req.body?.reason || 'Client CFS delete',
    });

    const existingProfile = await clientProfileStorageService.getClientProfile({ firmId: userFirmId, client });
    const factSheet = existingProfile?.profile?.factSheet || {};
    await clientProfileStorageService.updateClientProfile({
      firmId: userFirmId,
      client,
      actorXID: req.user?.xID || 'SYSTEM',
      partialProfileInput: { clientFactSheet: { ...factSheet, updatedAt: new Date() } },
    });

    res.json({
      success: true,
      message: 'File deleted from client CFS successfully',
    });
  } catch (error) {
    log.error('Error deleting client CFS file:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting file from client CFS',
      error: "Internal server error",
    });
  }
};

/**
 * Download Client CFS file (Admin and case users)
 * GET /api/clients/:clientId/cfs/files/:attachmentId/download
 * 
 * Downloads a file from the client's CFS
 * Accessible by admins and users with access to cases for this client
 */
const downloadClientCFSFile = async (req, res) => {
  try {
    const { clientId, attachmentId } = req.params;
    const userFirmId = req.user?.firmId;

    if (!userFirmId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
    }

    // Validate client exists
    const client = await ClientRepository.findByClientId(userFirmId, clientId, req.user?.role);

    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'Client not found or access denied',
      });
    }

    // Find attachment
    const Attachment = require('../models/Attachment.model');
    const attachment = await Attachment.findOne({
      _id: attachmentId,
      firmId: userFirmId,
      clientId: clientId,
      source: 'client_cfs',
    });

    if (!attachment) {
      return res.status(404).json({
        success: false,
        message: 'File not found or access denied',
      });
    }

    const provider = await StorageProviderFactory.getProvider(userFirmId);

    // Download from Google Drive
    if (!attachment.driveFileId) {
      return res.status(404).json({
        success: false,
        message: 'File not available in Google Drive',
      });
    }

    const fileStream = await provider.downloadFile(attachment.driveFileId);
    const safeFilename = sanitizeFilename(attachment.fileName);

    // Set response headers
    res.setHeader('Content-Type', attachment.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);

    // Stream file to response
    fileStream.pipe(res);
  } catch (error) {
    log.error('Error downloading client CFS file:', error);
    res.status(500).json({
      success: false,
      message: 'Error downloading file from client CFS',
      error: "Internal server error",
    });
  }
};



const listClientCfsComments = async (req, res) => {
  try {
    const { clientId } = req.params;
    const userFirmId = req.user?.firmId;
    const client = await ClientRepository.findByClientId(userFirmId, clientId, req.user?.role);
    if (!client) return res.status(404).json({ success: false, message: 'Client not found' });
    const profile = await clientProfileStorageService.getClientProfile({ firmId: userFirmId, client });
    const comments = profile?.profile?.factSheet?.comments || [];
    return res.json({ success: true, data: comments.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)) });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error fetching CFS comments', error: "Internal server error" });
  }
};

const addClientCfsComment = async (req, res) => {
  try {
    const { clientId } = req.params;
    const { commentText, attachments = [] } = req.body;
    const userFirmId = req.user?.firmId;
    const userXID = req.user?.xID;
    const client = await ClientRepository.findByClientId(userFirmId, clientId, req.user?.role);
    if (!client) return res.status(404).json({ success: false, message: 'Client not found' });
    const profile = await clientProfileStorageService.getClientProfile({ firmId: userFirmId, client });
    const factSheet = profile?.profile?.factSheet || {};
    const comments = Array.isArray(factSheet.comments) ? [...factSheet.comments] : [];
    const entry = {
      client_id: clientId,
      user_id: userXID,
      author_name: req.user?.name || req.user?.email || userXID,
      comment_text: commentText,
      created_at: new Date(),
      attachments: attachments.map((a) => ({
        file_name: a.file_name,
        file_url: a.file_url,
        uploaded_by: userXID,
        uploaded_at: new Date(),
      })),
    };
    comments.unshift(entry);
    await clientProfileStorageService.updateClientProfile({
      firmId: userFirmId,
      client,
      actorXID: userXID || 'SYSTEM',
      partialProfileInput: {
        clientFactSheet: {
          ...factSheet,
          comments,
          updatedAt: new Date(),
        },
      },
    });

    await logClientFactSheetAction({
      clientId,
      firmId: userFirmId,
      actionType: 'CLIENT_CFS_COMMENT_ADDED',
      description: `CFS comment added for client ${clientId}`,
      performedByXID: userXID,
      metadata: { commentLength: commentText?.length || 0 },
      req,
    });

    return res.status(201).json({ success: true, data: entry, message: 'Comment added' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error adding CFS comment', error: "Internal server error" });
  }
};

const listClientActivity = async (req, res) => {
  try {
    const { clientId } = req.params;
    const userFirmId = req.user?.firmId;
    const ClientAudit = require('../models/ClientAudit.model');
    const data = await ClientAudit.find({ clientId, firmId: userFirmId }).sort({ timestamp: -1 }).limit(100).lean();
    return res.json({
      success: true,
      data: data.map((item) => ({
        id: item._id,
        actionType: item.actionType,
        description: item.description,
        timestamp: item.timestamp,
        performedByXID: item.performedByXID,
        metadata: item.metadata,
        impersonationActive: item.impersonationActive,
      })),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error fetching client activity', error: "Internal server error" });
  }
};

const listClientDockets = async (req, res) => {
  try {
    const { clientId } = req.params;
    const { limit = 50, order = 'desc' } = req.query;
    const Case = require('../models/Case.model');
    const { clientDocketHistoryStorageService } = require('../services/clientDocketHistoryStorage.service');

    let queryChain = Case.find({ firmId: req.user.firmId, clientId })
      .sort({ createdAt: String(order).toLowerCase() === 'asc' ? 1 : -1 })
      .limit(parseInt(limit, 10))
      .select([
        'caseId', 'caseNumber', 'caseName', 'title', 'docketId', 'category', 'caseCategory', 'workType', 'workTypeName', 'categorySnapshot',
        'subcategory', 'subCategory', 'caseSubCategory', 'subCategoryName', 'subcategoryName', 'subCategorySnapshot',
        'status', 'lifecycle', 'state', 'createdAt', 'updatedAt', 'resolvedAt', 'filedAt', 'closedAt', 'completedAt',
        'assignedToName', 'assignedTo', 'assignedToXID', 'ownerName', 'ownerXID',
        'workbasketName', 'queueName', 'ownerTeamName', 'ownerTeamId', 'workbasket',
        'workbasketId'
      ].join(' '));

    if (typeof queryChain.populate === 'function') {
      queryChain = queryChain
        .populate('assignedTo', 'name xID')
        .populate('workbasketId', 'name')
        .populate('ownerTeamId', 'name');
    }

    const rows = await queryChain.lean();

    const mappedRows = rows.map((c) => {
      const mapped = { ...c };
      mapped.caseName = c.caseName || c.title || null;
      if (c.assignedTo) {
        mapped.assignedToName = c.assignedTo?.name || c.assignedToName || c.assignedToXID || null;
        mapped.assignedToXID = c.assignedTo?.xID || c.assignedToXID || null;
      }
      if (c.workbasketId || c.ownerTeamId) {
        mapped.workbasketName = c.workbasketId?.name || c.ownerTeamId?.name || c.workbasketName || null;
      }
      return mapped;
    });

    // Opportunistically sync client docket history snapshot to BYOS storage in background
    clientDocketHistoryStorageService.syncClientDocketHistory(req.user.firmId, clientId).catch(() => {});

    return res.status(200).json({ success: true, data: mappedRows });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error fetching client dockets' });
  }
};

module.exports = {
  getClients,
  getClientById,
  lookupMcaEntity,
  syncClientComplianceDeadlines: wrapWriteHandler(syncClientComplianceDeadlines),
  sendClientComplianceAlarm: wrapWriteHandler(sendClientComplianceAlarm),
  createClient,
  sendClientStatusOtp: wrapWriteHandler(sendClientStatusOtp),
  verifyClientStatusOtp: wrapWriteHandler(verifyClientStatusOtp),
  updateClient: wrapWriteHandler(updateClient),
  toggleClientStatus: wrapWriteHandler(toggleClientStatus),
  changeLegalName: wrapWriteHandler(changeLegalName),
  updateClientFactSheet: wrapWriteHandler(updateClientFactSheet),
  uploadFactSheetFile: wrapWriteHandler(uploadFactSheetFile),
  createClientCFSUploadIntent: wrapWriteHandler(createClientCFSUploadIntent),
  finalizeClientCFSUpload: wrapWriteHandler(finalizeClientCFSUpload),
  deleteFactSheetFile: wrapWriteHandler(deleteFactSheetFile),
  // Client CFS management
  uploadClientCFSFile: wrapWriteHandler(uploadClientCFSFile),
  listClientCFSFiles,
  deleteClientCFSFile: wrapWriteHandler(deleteClientCFSFile),
  downloadClientCFSFile,
  listClientCfsComments,
  addClientCfsComment: wrapWriteHandler(addClientCfsComment),
  listClientActivity,
  listClientDockets,
  repairClientEncryptionKey: wrapWriteHandler(repairClientEncryptionKey),
  __testables: {
    persistClientProfileOrRollback,
  },
};
