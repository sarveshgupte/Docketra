const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User.model');
const Case = require('../models/Case.model');
const Task = require('../models/Task');
const Firm = require('../models/Firm.model');
const Client = require('../models/Client.model');
const Team = require('../models/Team.model');
const Category = require('../models/Category.model');
const AuthAudit = require('../models/AuthAudit.model');
const CaseAudit = require('../models/CaseAudit.model');
const emailService = require('../services/email.service');
const CaseStatus = require('../domain/case/caseStatus');
const { logAdminAction, logCaseListViewed } = require('../services/auditLog.service');
const wrapWriteHandler = require('../middleware/wrapWriteHandler');
const { getDiagnosticsSnapshot } = require('../services/diagnostics.service');
const { restoreDocument, buildDiagnostics } = require('../services/softDelete.service');
const { getLatestTenantMetrics } = require('../services/tenantCaseMetrics.service');
const userRepository = require('../repositories/user.repository');
const clientRepository = require('../repositories/client.repository');
const categoryRepository = require('../repositories/category.repository');
const { assertFirmContext } = require('../utils/tenantGuard');
const {
  safeAuditLog,
  resetUserToInvitedState,
  normalizeFirmSettings,
  normalizeWorkSettings,
} = require('../services/adminController.service');
const { isExternalStorageEnabled } = require('../services/featureFlags.service');
const { assertPrimaryAdmin, getTagValidationError, normalizeId } = require('../utils/hierarchy.utils');
const { logAuditEvent, getAuditLogs } = require('../services/adminActionAudit.service');
const { writeSettingsAudit, listSettingsAudit } = require('../services/productAudit.service');
const settingsAuditService = require('../services/settingsAudit.service');
const { safeDecrypt } = require('../utils/encryption');
const log = require('../utils/log');
const { resolveFirmStorageState } = require('../services/storage/resolveFirmStorageState');
const { EVENTS: STRICT_STORAGE_EVENTS, logStrictStorageEvent } = require('../services/strictStorageAudit.service');
const { sendOtp, verifyOtp } = require('../services/otp.service');
const { collectFirmWeeklyAuditLogs, generateAuditCsv, sendWeeklyAuditDigestEmail } = require('../services/weeklyAuditDigest.service');
const { PIONEER_COHORT_CONFIG, isFirmGrantUnexpired, isFirmPioneerCohort, isFirmUnlimitedPilot } = require('../constants/subscriptionPlans');

/**
 * Admin Controller for Admin Panel Operations
 * PR #41 - Admin panel statistics and management
 * PR #48 - Admin resend invite email functionality
 * PR: Case Lifecycle - Admin dashboard for all cases, pending, filed
 */

const INVITE_TOKEN_EXPIRY_HOURS = 48; // 48 hours for invite tokens
const PASSWORD_RESET_TOKEN_EXPIRY_HOURS = 48;
const DEFAULT_STORAGE_MODE = 'docketra_managed';
const INTAKE_API_KEY_MASK = '••••••••••••••••';

const toNullableString = (value) => {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized || null;
};


const resolveOwnershipFirmIdOrReject = (req, res) => {
  const ownershipFirmId = req.ownershipFirmId || req.firm?.ownershipFirmId || null;
  if (!ownershipFirmId) {
    res.status(403).json({ success: false, message: 'Ownership firm context is required' });
    return null;
  }
  return ownershipFirmId;
};
const normalizeIntakePriority = (value) => {
  const normalized = toNullableString(value);
  if (!normalized) return null;
  const upper = normalized.toUpperCase();
  return ['LOW', 'MEDIUM', 'HIGH'].includes(upper) ? upper : null;
};

const normalizeCmsIntakeConfig = (config = {}, { includeApiKey = false } = {}) => {
  const decryptedKey = safeDecrypt(config?.intakeApiKey || null);
  return {
    autoCreateClient: Boolean(config?.autoCreateClient),
    autoCreateDocket: Boolean(config?.autoCreateDocket),
    defaultCategoryId: config?.defaultCategoryId ? String(config.defaultCategoryId) : null,
    defaultSubcategoryId: toNullableString(config?.defaultSubcategoryId),
    defaultWorkbasketId: config?.defaultWorkbasketId ? String(config.defaultWorkbasketId) : null,
    defaultPriority: normalizeIntakePriority(config?.defaultPriority),
    defaultAssignee: toNullableString(config?.defaultAssignee)?.toUpperCase() || null,
    intakeApiEnabled: Boolean(config?.intakeApiEnabled),
    intakeApiKeyConfigured: Boolean(decryptedKey),
    intakeApiKeyMasked: decryptedKey ? INTAKE_API_KEY_MASK : null,
    intakeApiKey: includeApiKey ? decryptedKey : null,
  };
};

/**
 * Get admin dashboard statistics
 * GET /api/admin/stats
 * 
 * Returns all counts needed for admin panel header badges:
 * - Total users
 * - Total clients (active + inactive)
 * - Total categories (including soft-deleted)
 * - Pending approvals
 * - All open cases (across all users)
 * - All pending cases (across all users)
 * - Filed cases
 * - Resolved cases
 * 
 * PR: Case Lifecycle - Added comprehensive case counts
 * PR: Fix Case Lifecycle - Added resolved cases count
 */
const getAdminStats = async (req, res) => {
  const fallbackData = {
    totalUsers: 0,
    totalClients: 0,
    totalCategories: 0,
    pendingApprovals: 0,
    allOpenCases: 0,
    allPendingCases: 0,
    filedCases: 0,
    resolvedCases: 0,
    overdueCases: 0,
    avgResolutionTimeSeconds: 0,
    metricsDate: null,
  };

  try {
    assertFirmContext(req);
    const tenantId = req.user?.firmId || req.firmId || req.tenant?.id || req.firm?.id;

    const [
      totalUsers,
      totalClients,
      totalCategories,
      latestMetrics,
      invitedUsers,
    ] = await Promise.all([
      userRepository.countUsers(tenantId, { status: { $ne: 'deleted' } }).catch(() => 0),
      clientRepository.countClients(tenantId).catch(() => 0),
      categoryRepository.countCategories(tenantId).catch(() => 0),
      getLatestTenantMetrics(tenantId).catch(() => null),
      userRepository.countUsers(tenantId, { status: 'invited' }).catch(() => 0),
    ]);

    res.json({
      success: true,
      data: {
        totalUsers,
        totalClients,
        totalCategories,
        pendingApprovals: (latestMetrics?.pendingApprovals || 0) + invitedUsers,
        allOpenCases: latestMetrics?.openCases || 0,
        allPendingCases: latestMetrics?.pendedCases || 0,
        filedCases: latestMetrics?.filedCases || 0,
        resolvedCases: latestMetrics?.resolvedCases || 0,
        overdueCases: latestMetrics?.overdueCases || 0,
        avgResolutionTimeSeconds: latestMetrics?.avgResolutionTimeSeconds || 0,
        metricsDate: latestMetrics?.date || null,
      },
    });
  } catch (error) {
    if (error.statusCode === 403) {
      return res.status(403).json({
        success: false,
        message: error.message,
      });
    }
    log.warn('ADMIN_STATS_FALLBACK', {
      req,
      error: error.message,
    });
    res.json({
      success: true,
      data: fallbackData,
    });
  }
};

/**
 * Resend invite email for a user who hasn't set password yet
 * POST /api/admin/users/:xID/resend-invite
 * 
 * PR #48: Admin-only endpoint to resend invite emails
 * - Bypasses password enforcement middleware
 * - Only works for users who haven't set password (mustSetPassword === true)
 * - Generates fresh invite token with 48-hour expiry
 * - Updates inviteSentAt timestamp
 */
const resendInviteEmail = async (req, res) => {
  try {
    const { xID } = req.params;
    
    if (!xID) {
      return res.status(400).json({
        success: false,
        message: 'xID is required',
      });
    }
    
    // Get admin from authenticated request
    const admin = req.user;
    log.info('ADMIN_INVITE_RESEND_REQUEST_RECEIVED', {
      req,
      firmId: admin.firmId,
      userXID: admin.xID,
      inviteXID: xID.toUpperCase(),
    });
    
    // Find target user by xID (same-firm only, prevent Superadmin access)
    const user = await User.findOne({ 
      xID: xID.toUpperCase(),
      firmId: admin.firmId,
    });
    
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found in your firm',
      });
    }
    
    const needsSetupLink = user.status === 'invited' || user.mustSetPassword || !user.passwordSetAt;
    if (!needsSetupLink) {
      return res.status(400).json({
        success: false,
        message: 'This user has already set a password. Use Reset Password instead.',
      });
    }
    
    // Generate new secure invite token (48-hour expiry)
    const token = emailService.generateSecureToken();
    const tokenHash = emailService.hashToken(token);
    const tokenExpiry = new Date(Date.now() + INVITE_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);
    
    // Update token and inviteSentAt timestamp
    resetUserToInvitedState(user, {
      tokenHash,
      tokenExpiry,
      inviteSentAt: new Date(),
    });
    await user.save();
    log.info('ADMIN_INVITE_RECORD_UPDATED', {
      req,
      firmId: admin.firmId,
      userXID: admin.xID,
      inviteXID: user.xID,
      invitedEmail: emailService.maskEmail(user.email),
      inviteExpiry: tokenExpiry.toISOString(),
    });
    
    // Fetch firmSlug for email
    let firmSlug = null;
    let firmName = null;
    if (user.firmId) {
      const Firm = require('../models/Firm.model');
      const firm = await Firm.findById(user.firmId);
      if (firm) {
        firmSlug = firm.firmSlug;
        firmName = firm.name;
      }
    }
    
    // Send invite reminder email with xID
    try {
      const emailResult = await emailService.sendPasswordSetupReminderEmail({
        email: user.email,
        name: user.name,
        token: token,
        xID: user.xID,
        firmSlug: firmSlug,
        role: user.role,
        firmName: firmName || undefined,
        invitedBy: admin.name || admin.xID,
        req,
      });
      
      if (!emailResult.success) {
        log.warn('ADMIN_INVITE_EMAIL_FAILED', {
          req,
          firmId: admin.firmId,
          userXID: admin.xID,
          inviteXID: user.xID,
          invitedEmail: emailService.maskEmail(user.email),
          error: emailResult.error,
        });
        
        // Log failure but continue - token was updated
        await safeAuditLog({
          xID: user.xID,
          actionType: 'InviteEmailResendFailed',
          description: `Admin attempted to resend invite email but delivery failed`,
          performedBy: admin.xID,
          ipAddress: req.ip,
        });
        
        return res.status(500).json({
          success: false,
          message: 'Failed to send setup link. Please check email service configuration.',
        });
      }

      log.info('ADMIN_INVITE_EMAIL_SENT', {
        req,
        firmId: admin.firmId,
        userXID: admin.xID,
        inviteXID: user.xID,
        invitedEmail: emailService.maskEmail(user.email),
      });
      
      // Log successful email send
      await safeAuditLog({
        xID: user.xID,
        actionType: 'InviteEmailResent',
        description: `Admin resent invite email to ${emailService.maskEmail(user.email)}`,
        performedBy: admin.xID,
        ipAddress: req.ip,
      });
      
      res.json({
        success: true,
        message: 'Setup link sent successfully',
      });
    } catch (emailError) {
      log.error('ADMIN_INVITE_EMAIL_FAILED', {
        req,
        firmId: admin.firmId,
        userXID: admin.xID,
        inviteXID: user.xID,
        invitedEmail: emailService.maskEmail(user.email),
        error: emailError.message,
      });
      
      // Log failure
      await safeAuditLog({
        xID: user.xID,
        actionType: 'InviteEmailResendFailed',
        description: `Admin attempted to resend invite email but delivery failed`,
        performedBy: admin.xID,
        ipAddress: req.ip,
      });
      
      return res.status(500).json({
        success: false,
        message: 'Failed to send setup link. Please check email service configuration.',
      });
    }
  } catch (error) {
    log.error('[ADMIN] Error resending invite email:', error);
    res.status(500).json({
      success: false,
      message: 'Error resending invite email',
      error: error.message,
    });
  }
};

/**
 * Send a password reset/setup link for a firm user.
 * POST /api/admin/users/:xID/reset-password
 */
const sendUserPasswordReset = async (req, res) => {
  try {
    const { xID } = req.params;
    if (!xID) {
      return res.status(400).json({
        success: false,
        message: 'xID is required',
      });
    }

    const admin = req.user;
    const user = await User.findOne({
      xID: xID.toUpperCase(),
      firmId: admin.firmId,
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found in your firm',
      });
    }

    const token = emailService.generateSecureToken();
    const tokenHash = emailService.hashToken(token);
    const tokenExpiry = new Date(Date.now() + PASSWORD_RESET_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);

    resetUserToInvitedState(user, {
      tokenHash,
      tokenExpiry,
      inviteSentAt: new Date(),
    });
    user.passwordHash = null;
    user.passwordSet = false;
    user.passwordSetAt = null;
    user.passwordExpiresAt = null;
    user.passwordResetTokenHash = null;
    user.passwordResetExpires = null;
    user.failedLoginAttempts = 0;
    user.lockUntil = null;

    await user.save();

    const firm = user.firmId
      ? await Firm.findById(user.firmId).select('firmSlug name').lean()
      : null;

    try {
      const emailResult = await emailService.sendPasswordSetupEmail({
        email: user.email,
        name: user.name,
        token,
        xID: user.xID,
        firmSlug: firm?.firmSlug || null,
        role: user.role,
        firmName: firm?.name || undefined,
        invitedBy: admin.name || admin.xID,
        req,
      });

      if (!emailResult.success) {
        throw new Error(emailResult.error || 'Email provider did not confirm delivery');
      }
    } catch (emailError) {
      log.error('ADMIN_PASSWORD_RESET_EMAIL_FAILED', {
        req,
        firmId: admin.firmId,
        userXID: admin.xID,
        targetXID: user.xID,
        targetEmail: emailService.maskEmail(user.email),
        error: emailError.message,
      });
      await safeAuditLog({
        xID: user.xID,
        firmId: user.firmId,
        userId: user._id,
        actionType: 'PasswordResetEmailFailed',
        description: 'Admin attempted to send password reset setup link but delivery failed',
        performedBy: admin.xID,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });
      return res.status(500).json({
        success: false,
        message: 'Failed to send password reset link. Please check email service configuration.',
      });
    }

    await safeAuditLog({
      xID: user.xID,
      firmId: user.firmId,
      userId: user._id,
      actionType: 'PasswordResetEmailSent',
      description: `Admin sent password reset setup link to ${emailService.maskEmail(user.email)}`,
      performedBy: admin.xID,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.json({
      success: true,
      message: 'Password reset link sent successfully',
    });
  } catch (error) {
    log.error('[ADMIN] Error sending password reset link:', error);
    return res.status(500).json({
      success: false,
      message: 'Error sending password reset link',
      error: error.message,
    });
  }
};

/**
 * Get all open cases (Admin view)
 * GET /api/admin/cases/open
 * 
 * Returns all cases with status OPEN across all users.
 * Admins can see all open cases regardless of assignment.
 * 
 * PR: Case Lifecycle - Admin visibility for all open cases
 */
const getAllOpenCases = async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    
    const firmScope = { firmId: req.firmId };

    // ⚡ Bolt Performance Optimization:
    // Replaced concurrent countDocuments() and find() queries with a single find() using limit(limit + 1).
    // Impact: Eliminates an entire database count operation, reducing latency and DB load.
    // Expected improvement: ~50% reduction in database queries for this endpoint.
    const limitNum = parseInt(limit);
    const skipNum = (parseInt(page) - 1) * limitNum;
    const casesWithExtra = await Case.find({ ...firmScope, status: CaseStatus.OPEN })
      .select('caseId caseName category createdAt updatedAt status clientId assignedTo')
      .sort({ createdAt: -1 })
      .skip(skipNum)
      .limit(limitNum + 1)
      .lean();

    const hasMore = casesWithExtra.length > limitNum;
    const cases = hasMore ? casesWithExtra.slice(0, limitNum) : casesWithExtra;
    const total = hasMore ? skipNum + limitNum + 1 : skipNum + cases.length;
    
    // Log admin action for audit
    await logCaseListViewed({
      viewerXID: req.user.xID,
      filters: { status: CaseStatus.OPEN },
      listType: 'ADMIN_ALL_OPEN_CASES',
      resultCount: cases.length,
      req,
    });
    
    res.json({
      success: true,
      data: cases,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Error fetching open cases',
      error: error.message,
    });
  }
};

/**
 * Get all pending cases (Admin view)
 * GET /api/admin/cases/pending
 * 
 * Returns all cases with status PENDING across all users.
 * Admins can see all pending cases regardless of who pended them.
 * 
 * PR: Case Lifecycle - Admin visibility for all pending cases
 */
const getAllPendingCases = async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    
    const firmScope = { firmId: req.firmId };

    // ⚡ Bolt Performance Optimization:
    // Replaced concurrent countDocuments() and find() queries with a single find() using limit(limit + 1).
    // Impact: Eliminates an entire database count operation, reducing latency and DB load.
    // Expected improvement: ~50% reduction in database queries for this endpoint.
    const limitNum = parseInt(limit);
    const skipNum = (parseInt(page) - 1) * limitNum;
    const casesWithExtra = await Case.find({ ...firmScope, status: CaseStatus.PENDING })
      .select('caseId caseName category createdAt updatedAt status clientId assignedTo pendedByXID pendingUntil')
      .sort({ pendingUntil: 1 }) // Sort by pending deadline (earliest first)
      .skip(skipNum)
      .limit(limitNum + 1)
      .lean();

    const hasMore = casesWithExtra.length > limitNum;
    const cases = hasMore ? casesWithExtra.slice(0, limitNum) : casesWithExtra;
    const total = hasMore ? skipNum + limitNum + 1 : skipNum + cases.length;
    
    // Log admin action for audit
    await logCaseListViewed({
      viewerXID: req.user.xID,
      filters: { status: CaseStatus.PENDING },
      listType: 'ADMIN_ALL_PENDING_CASES',
      resultCount: cases.length,
      req,
    });
    
    res.json({
      success: true,
      data: cases,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Error fetching pending cases',
      error: error.message,
    });
  }
};

/**
 * Get all filed cases (Admin view)
 * GET /api/admin/cases/filed
 * 
 * Returns all cases with status FILED.
 * Filed cases are hidden from employees and only visible to admins.
 * 
 * PR: Case Lifecycle - Admin visibility for filed cases
 */
const getAllFiledCases = async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    
    const firmScope = { firmId: req.firmId };

    // ⚡ Bolt Performance Optimization:
    // Replaced concurrent countDocuments() and find() queries with a single find() using limit(limit + 1).
    // Impact: Eliminates an entire database count operation, reducing latency and DB load.
    // Expected improvement: ~50% reduction in database queries for this endpoint.
    const limitNum = parseInt(limit);
    const skipNum = (parseInt(page) - 1) * limitNum;
    const casesWithExtra = await Case.find({ ...firmScope, status: CaseStatus.FILED })
      .select('caseId caseName category createdAt updatedAt status clientId assignedTo lastActionByXID lastActionAt')
      .sort({ lastActionAt: -1 }) // Sort by last action (most recently filed first)
      .skip(skipNum)
      .limit(limitNum + 1)
      .lean();

    const hasMore = casesWithExtra.length > limitNum;
    const cases = hasMore ? casesWithExtra.slice(0, limitNum) : casesWithExtra;
    const total = hasMore ? skipNum + limitNum + 1 : skipNum + cases.length;
    
    // MANDATORY: Log admin filed cases access for audit
    await logAdminAction({
      adminXID: req.user.xID,
      actionType: 'ADMIN_FILED_CASES_VIEWED',
      metadata: {
        page: parseInt(page),
        limit: parseInt(limit),
        resultCount: cases.length,
        total,
      },
      req,
    });
    
    res.json({
      success: true,
      data: cases,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Error fetching filed cases',
      error: error.message,
    });
  }
};

/**
 * Get all resolved cases (Admin view)
 * GET /api/admin/cases/resolved
 * 
 * Returns all cases with status RESOLVED.
 * Admins can see all resolved cases regardless of who resolved them.
 * 
 * PR: Fix Case Lifecycle - Admin visibility for resolved cases
 */
const getAllResolvedCases = async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    
    const firmScope = { firmId: req.firmId };

    // ⚡ Bolt Performance Optimization:
    // Replaced concurrent countDocuments() and find() queries with a single find() using limit(limit + 1).
    // Impact: Eliminates an entire database count operation, reducing latency and DB load.
    // Expected improvement: ~50% reduction in database queries for this endpoint.
    const limitNum = parseInt(limit);
    const skipNum = (parseInt(page) - 1) * limitNum;
    const casesWithExtra = await Case.find({ ...firmScope, status: CaseStatus.RESOLVED })
      .select('caseId caseName category createdAt updatedAt status clientId assignedTo lastActionByXID lastActionAt')
      .sort({ lastActionAt: -1 }) // Sort by last action (most recently resolved first)
      .skip(skipNum)
      .limit(limitNum + 1)
      .lean();

    const hasMore = casesWithExtra.length > limitNum;
    const cases = hasMore ? casesWithExtra.slice(0, limitNum) : casesWithExtra;
    const total = hasMore ? skipNum + limitNum + 1 : skipNum + cases.length;
    
    // Log admin action for audit
    await logAdminAction({
      adminXID: req.user.xID,
      actionType: 'ADMIN_RESOLVED_CASES_VIEWED',
      metadata: {
        page: parseInt(page),
        limit: parseInt(limit),
        resultCount: cases.length,
        total,
      },
      req,
    });
    
    res.json({
      success: true,
      data: cases,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Error fetching resolved cases',
      error: error.message,
    });
  }
};

/**
 * Update user's restricted client list (Admin only)
 * PATCH /api/admin/users/:xID/restrict-clients
 * 
 * Allows admin to manage which clients a user cannot access (deny-list approach).
 * Default: empty array means user can access all clients.
 * 
 * Request body:
 * {
 *   restrictedClientIds: ["C123456", "C123457"] // Array of client IDs to restrict
 * }
 */
const updateRestrictedClients = async (req, res) => {
  try {
    const { xID } = req.params;
    const { accessMode, clientIds = [] } = req.body;

    if (!xID) {
      return res.status(400).json({ success: false, message: 'xID is required' });
    }

    if (!['ALL', 'SELECTED'].includes(accessMode)) {
      return res.status(400).json({ success: false, message: 'accessMode must be ALL or SELECTED' });
    }

    const admin = req.user;

    // Find target user by xID (same-firm only) — lean() to avoid session conflicts with user.save()
    const user = await User.findOne({ xID: xID.toUpperCase(), firmId: admin.firmId }).lean();

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found in your firm' });
    }

    if (String(user.role || '').toUpperCase() === 'PRIMARY_ADMIN') {
      return res.status(403).json({
        success: false,
        message: 'Primary Admin client access cannot be restricted through Team Management',
      });
    }

    const normalizedClientIds = Array.isArray(clientIds)
      ? [...new Set(clientIds.map((id) => String(id).trim().toUpperCase()).filter(Boolean))]
      : [];

    const invalidIds = normalizedClientIds.filter((id) => !/^C\d{6}$/.test(id));
    if (invalidIds.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Invalid client ID format: ${invalidIds.join(', ')}. Must be C123456 format.`,
      });
    }

    if (accessMode === 'SELECTED' && normalizedClientIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'SELECTED accessMode requires at least one clientId',
      });
    }

    // Resolve the new clientAccess array
    let newClientAccess = [];
    if (normalizedClientIds.length > 0) {
      // ⚡ Bolt: Removed redundant Client.countDocuments() query and merged it into Client.find()
      // 💡 What: Combined the firm validation check and the _id retrieval into a single find() query.
      // 🎯 Why: Previously, countDocuments was used to validate ownership, immediately followed by find() to fetch the same documents' IDs. Doing both in one round-trip saves a database query.
      // 📊 Impact: Eliminates 1 unnecessary sequential database query per update request.
      const clientDocs = await Client
        .find({ firmId: admin.firmId, clientId: { $in: normalizedClientIds } })
        .select('_id clientId')
        .lean();

      if (clientDocs.length !== normalizedClientIds.length) {
        return res.status(400).json({
          success: false,
          message: 'All selected clients must belong to your firm',
        });
      }

      if (accessMode === 'SELECTED') {
        newClientAccess = clientDocs.map((doc) => doc._id);
      }
    }

    // Use findOneAndUpdate to avoid Mongoose session-association conflicts
    // (user.save() on a lean-fetched or session-mismatched doc throws
    // "Cannot set a document's session to null after initialization")
    await User.findOneAndUpdate(
      { xID: xID.toUpperCase(), firmId: admin.firmId },
      { $set: { clientAccess: newClientAccess } },
      { new: false },
    );

    // Non-blocking audit log — never let this fail the request
    try {
      const previousClientAccess = Array.isArray(user.clientAccess)
        ? user.clientAccess.map((id) => String(id))
        : [];
      await logAdminAction({
        adminXID: admin.xID,
        actionType: 'USER_CLIENT_ACCESS_UPDATED',
        targetXID: user.xID,
        metadata: {
          accessMode,
          previousClientAccess,
          clientIds: normalizedClientIds,
          previousCount: previousClientAccess.length,
          newCount: normalizedClientIds.length,
        },
        req,
      });
    } catch (auditErr) {
      log.warn('[ADMIN] Non-fatal: audit log failed for updateRestrictedClients', { error: auditErr.message });
    }

    return res.json({
      success: true,
      message: 'User client access restrictions updated successfully',
      data: { xID: user.xID, accessMode, clientIds: normalizedClientIds },
    });
  } catch (error) {
    log.error('[ADMIN] Error updating restricted clients:', error);
    return res.status(500).json({
      success: false,
      message: 'Error updating client access restrictions',
    });
  }
};

/**
 * Update user-level QC sampling rate (Admin only)
 * PATCH /api/admin/users/:xID/qc-sampling-rate
 */
const updateQcSamplingRate = async (req, res) => {
  try {
    const { xID } = req.params;
    const { qcSamplingRate } = req.body;

    if (!xID) {
      return res.status(400).json({ success: false, message: 'xID is required' });
    }

    const admin = req.user;

    const user = await User.findOne({ xID: xID.toUpperCase(), firmId: admin.firmId }).lean();

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found in your firm' });
    }

    let parsedRate = null;
    if (qcSamplingRate !== undefined && qcSamplingRate !== null && qcSamplingRate !== '') {
      parsedRate = Math.round(Number(qcSamplingRate));
      if (isNaN(parsedRate) || parsedRate < 0 || parsedRate > 100) {
        return res.status(400).json({ success: false, message: 'qcSamplingRate must be a number between 0 and 100' });
      }
    }

    await User.findOneAndUpdate(
      { xID: xID.toUpperCase(), firmId: admin.firmId },
      { $set: { qcSamplingRate: parsedRate } },
      { new: false }
    );

    try {
      await logAdminAction({
        adminXID: admin.xID,
        actionType: 'USER_QC_SAMPLING_RATE_UPDATED',
        targetXID: user.xID,
        metadata: {
          previousRate: user.qcSamplingRate,
          newRate: parsedRate,
        },
        req,
      });
    } catch (auditErr) {
      log.warn('[ADMIN] Non-fatal: audit log failed for updateQcSamplingRate', { error: auditErr.message });
    }

    return res.json({
      success: true,
      message: 'User QC sampling rate updated successfully',
      data: { xID: user.xID, qcSamplingRate: parsedRate },
    });
  } catch (error) {
    log.error('[ADMIN] Error updating QC sampling rate:', error);
    return res.status(500).json({
      success: false,
      message: 'Error updating QC sampling rate',
    });
  }
};

/**
 * Get firm and work settings (Admin only)
 * GET /api/admin/firm-settings
 */
const getFirmSettings = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const firm = await Firm.findById(ownershipFirmId).select('settings legalConsent');
    if (!firm) {
      return res.status(404).json({ success: false, message: 'Firm not found' });
    }

    return res.json({
      success: true,
      data: {
        firm: normalizeFirmSettings(firm.settings?.firm || {}),
        work: normalizeWorkSettings(firm.settings?.work || {}),
        legalConsent: firm.legalConsent || null,
      },
    });
  } catch (error) {
    log.error('[ADMIN] Error fetching firm settings:', error);
    return res.status(500).json({
      success: false,
      message: 'Error fetching firm settings',
      error: error.message,
    });
  }
};

/**
 * Update firm and work settings (Admin only)
 * PUT /api/admin/firm-settings
 */
const updateFirmSettings = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const tenantId = req.user?.firmId || req.firmId;
    if (!tenantId) {
      return res.status(403).json({
        success: false,
        message: 'Tenant context is required',
      });
    }

    const firm = await Firm.findById(ownershipFirmId);
    if (!firm) {
      return res.status(404).json({ success: false, message: 'Firm not found' });
    }

    const previousSettings = {
      firm: normalizeFirmSettings(firm.settings?.firm || {}),
      work: normalizeWorkSettings(firm.settings?.work || {}),
    };
    const requestedFirmSettings = req.body?.firm ? normalizeFirmSettings(req.body.firm) : previousSettings.firm;
    const requestedWorkSettings = req.body?.work ? normalizeWorkSettings(req.body.work) : previousSettings.work;

    if (requestedFirmSettings.strictFirmOwnedStorage) {
      const state = resolveFirmStorageState(firm);
      const byosHealthy = state.isFirmConnected && state.connectionStatus === 'ACTIVE_BYOS';
      if (!byosHealthy) {
        logStrictStorageEvent({
          event: STRICT_STORAGE_EVENTS.BYOS_REQUIRED,
          firmId: firm.firmId || ownershipFirmId,
          actorXid: req.user?.xID || null,
          requestId: req.requestId || null,
          providerMode: state.mode || (state.isManaged ? 'managed_fallback' : 'firm_connected'),
          targetPathCategory: null,
        });
        return res.status(400).json({
          success: false,
          error: 'strict_storage_requires_byos',
          message: 'Connect firm Google Drive before enabling strict mode.',
        });
      }
    }

    if (!firm.settings) {
      firm.settings = {};
    }
    firm.settings.firm = requestedFirmSettings;
    firm.settings.work = requestedWorkSettings;
    await firm.save();

    const nextSettings = {
      firm: normalizeFirmSettings(firm.settings?.firm || {}),
      work: normalizeWorkSettings(firm.settings?.work || {}),
    };
    const sideEffects = [
      writeSettingsAudit({
        req,
        settingsKey: 'firm-settings',
        action: 'CONFIG_CHANGED',
        oldDoc: previousSettings,
        newDoc: nextSettings,
        metadata: { source: 'admin.updateFirmSettings' },
        dedupeKey: 'firm-settings-update',
      }),
      logAdminAction({
        adminXID: req.user?.xID,
        actionType: 'FIRM_SETTINGS_UPDATED',
        targetFirmId: firm.firmId,
        metadata: {
          previous: previousSettings,
          next: nextSettings,
        },
        req,
      }),
      settingsAuditService.logConfigChange({
        firmId: ownershipFirmId,
        action: 'FIRM_CONFIG_UPDATED',
        entityType: 'firm.settings.firm',
        entityId: firm.firmId,
        performedBy: req.user?.xID,
        performedByRole: req.user?.role,
        before: previousSettings.firm,
        after: nextSettings.firm,
        metadata: { source: 'admin.controller.updateFirmSettings' },
      }),
      settingsAuditService.logWorkflowChange({
        firmId: ownershipFirmId,
        action: 'WORKFLOW_SETTINGS_UPDATED',
        entityType: 'firm.settings.work',
        entityId: firm.firmId,
        performedBy: req.user?.xID,
        performedByRole: req.user?.role,
        before: previousSettings.work,
        after: nextSettings.work,
        metadata: { source: 'admin.controller.updateFirmSettings' },
      }),
      logAuditEvent({
        firmId: ownershipFirmId,
        actorId: req.user?._id,
        action: 'FIRM_SETTINGS_UPDATED',
        metadata: {
          previous: previousSettings.firm,
          next: nextSettings.firm,
        },
      }),
    ];

    if (previousSettings.firm.strictFirmOwnedStorage !== nextSettings.firm.strictFirmOwnedStorage) {
      sideEffects.push(Promise.resolve().then(() => logStrictStorageEvent({
        event: nextSettings.firm.strictFirmOwnedStorage ? STRICT_STORAGE_EVENTS.ENABLED : STRICT_STORAGE_EVENTS.DISABLED,
        firmId: firm.firmId || ownershipFirmId,
        actorXid: req.user?.xID || null,
        requestId: req.requestId || null,
        providerMode: nextSettings.firm.strictFirmOwnedStorage ? 'firm_connected' : 'managed_fallback',
        targetPathCategory: null,
      })));
    }

    const sideEffectResults = await Promise.allSettled(sideEffects);
    sideEffectResults.forEach((result, index) => {
      if (result.status === 'rejected') {
        log.warn('[ADMIN] Non-blocking firm settings side effect failed', {
          sideEffectIndex: index,
          requestId: req.requestId || null,
          error: result.reason?.message || result.reason,
        });
      }
    });

    return res.json({
      success: true,
      message: 'Firm settings updated successfully',
      data: nextSettings,
    });
  } catch (error) {
    log.error('[ADMIN] Error updating firm settings:', error);
    return res.status(500).json({
      success: false,
      message: 'Error updating firm settings',
      error: error.message,
    });
  }
};

/**
 * Get CMS intake settings (Admin only)
 * GET /api/admin/cms-intake-settings
 */
const getCmsIntakeSettings = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;
    const tenantId = req.user?.firmId;

    const [firm, workbaskets, categories, assignees] = await Promise.all([
      Firm.findById(ownershipFirmId).select('intakeConfig.cms firmId'),
      Team.find({ firmId: tenantId, isActive: true }).select('_id name').sort({ name: 1 }).lean(),
      Category.find({ firmId: tenantId, isActive: true }).select('_id name subcategories').sort({ name: 1 }).lean(),
      User.find({ firmId: tenantId, status: { $ne: 'deleted' }, isActive: true, role: { $in: ['PRIMARY_ADMIN', 'ADMIN', 'MANAGER', 'USER'] } })
        .select('xID name email role')
        .sort({ name: 1 })
        .lean(),
    ]);

    if (!firm) {
      return res.status(404).json({ success: false, message: 'Firm not found' });
    }

    const categoryOptions = categories.map((category) => ({
      id: String(category._id),
      name: category.name,
      subcategories: Array.isArray(category.subcategories)
        ? category.subcategories
          .filter((entry) => entry?.isActive !== false)
          .map((entry) => ({ id: String(entry.id || ''), name: entry.name || '' }))
        : [],
    }));

    const intakeSettings = normalizeCmsIntakeConfig(firm.intakeConfig?.cms || {}, {
      includeApiKey: String(req.query?.includeApiKey || '').toLowerCase() === 'true',
    });

    return res.json({
      success: true,
      data: {
        intake: intakeSettings,
        options: {
          workbaskets: workbaskets.map((entry) => ({ id: String(entry._id), name: entry.name })),
          categories: categoryOptions,
          priorities: ['LOW', 'MEDIUM', 'HIGH'],
          assignees: assignees.map((user) => ({
            xid: String(user.xID || '').toUpperCase(),
            name: user.name || user.email || String(user.xID || '').toUpperCase(),
            role: user.role || 'USER',
          })),
        },
      },
    });
  } catch (error) {
    log.error('[ADMIN] Error fetching CMS intake settings:', error);
    return res.status(500).json({
      success: false,
      message: 'Error fetching CMS intake settings',
      error: error.message,
    });
  }
};

/**
 * Update CMS intake settings (Admin only)
 * PUT /api/admin/cms-intake-settings
 */
const updateCmsIntakeSettings = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const tenantId = req.user?.firmId || req.firmId;
    if (!tenantId) {
      return res.status(403).json({
        success: false,
        message: 'Tenant context is required',
      });
    }

    const firm = await Firm.findById(ownershipFirmId);
    if (!firm) {
      return res.status(404).json({ success: false, message: 'Firm not found' });
    }

    const previousIntakeSettings = normalizeCmsIntakeConfig(firm.intakeConfig?.cms || {});
    const body = req.body || {};
    const nextCmsConfig = {
      ...(firm.intakeConfig?.cms || {}),
      autoCreateClient: Boolean(body.autoCreateClient),
      autoCreateDocket: Boolean(body.autoCreateDocket),
      intakeApiEnabled: Boolean(body.intakeApiEnabled),
      defaultCategoryId: mongoose.isValidObjectId(body.defaultCategoryId) ? body.defaultCategoryId : null,
      defaultSubcategoryId: toNullableString(body.defaultSubcategoryId),
      defaultWorkbasketId: mongoose.isValidObjectId(body.defaultWorkbasketId) ? body.defaultWorkbasketId : null,
      defaultPriority: normalizeIntakePriority(body.defaultPriority),
      defaultAssignee: toNullableString(body.defaultAssignee)?.toUpperCase() || null,
    };

    if (nextCmsConfig.defaultCategoryId && nextCmsConfig.defaultSubcategoryId) {
      const category = await Category.findOne({
        _id: nextCmsConfig.defaultCategoryId,
        firmId: tenantId,
        isActive: true,
        'subcategories.id': nextCmsConfig.defaultSubcategoryId,
      })
        .select('_id subcategories')
        .lean();

      if (!category) {
        return res.status(400).json({
          success: false,
          message: 'Default subcategory must belong to the selected active category',
        });
      }
    } else if (nextCmsConfig.defaultSubcategoryId && !nextCmsConfig.defaultCategoryId) {
      return res.status(400).json({
        success: false,
        message: 'Default category is required when default subcategory is provided',
      });
    }

    if (nextCmsConfig.defaultWorkbasketId) {
      const workbasket = await Team.findOne({ _id: nextCmsConfig.defaultWorkbasketId, firmId: tenantId, isActive: true }).select('_id').lean();
      if (!workbasket) {
        return res.status(400).json({
          success: false,
          message: 'Default workbasket must be an active workbasket from this firm',
        });
      }
    }

    if (nextCmsConfig.defaultAssignee) {
      const assignee = await User.findOne({
        firmId: tenantId,
        xID: nextCmsConfig.defaultAssignee,
        status: { $ne: 'deleted' },
        isActive: true,
      }).select('_id');
      if (!assignee) {
        return res.status(400).json({
          success: false,
          message: 'Default assignee must be an active firm user',
        });
      }
    }

    const previousKey = firm.intakeConfig?.cms?.intakeApiKey || null;
    firm.intakeConfig = {
      ...(firm.intakeConfig || {}),
      cms: {
        ...(firm.intakeConfig?.cms || {}),
        ...nextCmsConfig,
        intakeApiKey: previousKey,
      },
    };
    await firm.save();

    const nextIntakeSettings = normalizeCmsIntakeConfig(firm.intakeConfig?.cms || {});
    await writeSettingsAudit({
      req,
      settingsKey: 'cms-intake-settings',
      action: 'CONFIG_CHANGED',
      oldDoc: previousIntakeSettings,
      newDoc: nextIntakeSettings,
      metadata: { source: 'admin.updateCmsIntakeSettings' },
      dedupeKey: 'cms-intake-settings-update',
    });

    return res.json({
      success: true,
      message: 'CMS intake settings updated successfully',
      data: nextIntakeSettings,
    });
  } catch (error) {
    log.error('[ADMIN] Error updating CMS intake settings:', error);
    return res.status(500).json({
      success: false,
      message: 'Error updating CMS intake settings',
      error: error.message,
    });
  }
};

/**
 * Regenerate CMS intake API key (Admin only)
 * POST /api/admin/cms-intake-settings/intake-api-key/regenerate
 */
const regenerateCmsIntakeApiKey = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const firm = await Firm.findById(ownershipFirmId).select('intakeConfig');
    if (!firm) {
      return res.status(404).json({ success: false, message: 'Firm not found' });
    }

    const newApiKey = crypto.randomBytes(24).toString('hex');
    firm.intakeConfig = {
      ...(firm.intakeConfig || {}),
      cms: {
        ...(firm.intakeConfig?.cms || {}),
        intakeApiKey: newApiKey,
      },
    };
    await firm.save();

    const nextIntakeSettings = normalizeCmsIntakeConfig(firm.intakeConfig?.cms || {});
    await writeSettingsAudit({
      req,
      settingsKey: 'cms-intake-settings',
      action: 'API_KEY_REGENERATED',
      oldDoc: { intakeApiKeyConfigured: true },
      newDoc: { intakeApiKeyConfigured: true },
      metadata: { source: 'admin.regenerateCmsIntakeApiKey' },
      dedupeKey: 'cms-intake-api-key-regenerate',
    });

    return res.json({
      success: true,
      message: 'CMS intake API key regenerated',
      data: {
        intake: {
          ...nextIntakeSettings,
          intakeApiKey: newApiKey,
        },
      },
    });
  } catch (error) {
    log.error('[ADMIN] Error regenerating CMS intake API key:', error);
    return res.status(500).json({
      success: false,
      message: 'Error regenerating CMS intake API key',
      error: error.message,
    });
  }
};

/**
 * Get firm-scoped admin activity feed for settings/governance surfaces
 * GET /api/admin/firm-settings/activity
 */
const getFirmSettingsActivity = async (req, res) => {
  try {
    const firmId = req.user?.firmId;
    if (!firmId) {
      return res.status(403).json({ success: false, message: 'Firm context is required' });
    }

    const rawPage = parseInt(req.query?.page, 10);
    const rawLimit = parseInt(req.query?.limit, 10);
    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 25;

    const caseActionTypes = [
      'USER_CLIENT_ACCESS_UPDATED',
      'FIRM_SETTINGS_UPDATED',
      'STORAGE_CONFIGURATION_UPDATED',
      'STORAGE_CONFIGURATION_DISCONNECTED',
    ];

    const authActionTypes = [
      'AdminMutation',
      'ClientStatusChanged',
      'UserCreated',
      'AccountActivated',
      'AccountDeactivated',
      'InviteEmailResent',
      'PasswordResetByAdmin',
      'SetupLinkResent',
    ];

    const offset = (page - 1) * limit;
    const fetchLimit = Math.max(limit, Math.min(page * limit, 5000));

    // ⚡ Bolt: Group independent database queries concurrently
    // 💡 What: Replaced sequential execution of two Promise.all blocks (counts then finds) with a single concurrent Promise.all.
    const [caseAuditTotal, authAuditTotal, caseAuditRows, authAuditRows] = await Promise.all([
      CaseAudit.countDocuments({
        firmId,
        actionType: { $in: caseActionTypes },
      }),
      AuthAudit.countDocuments({
        firmId,
        actionType: { $in: authActionTypes },
      }),
      CaseAudit.find({
        firmId,
        actionType: { $in: caseActionTypes },
      })
        .sort({ timestamp: -1 })
        .limit(fetchLimit)
        .lean(),
      AuthAudit.find({
        firmId,
        actionType: { $in: authActionTypes },
      })
        .sort({ timestamp: -1 })
        .limit(fetchLimit)
        .lean(),
    ]);

    const total = Number(caseAuditTotal || 0) + Number(authAuditTotal || 0);

    const mutationMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
    const authMapped = authAuditRows
      .filter((row) => {
        if (row.actionType !== 'AdminMutation') return true;
        const route = String(row.metadata?.route || '');
        const method = String(row.metadata?.method || '').toUpperCase();
        const isAdminMutationRoute = (route.startsWith('/api/admin') || route.startsWith('/api/bulk-upload'))
          && mutationMethods.has(method);
        return isAdminMutationRoute;
      })
      .map((row) => ({
        id: `auth-${row._id}`,
        source: 'AuthAudit',
        xID: row.xID || row.performedBy || 'UNKNOWN',
        action: row.actionType,
        description: row.description,
        timestamp: row.timestamp,
        metadata: row.metadata || {},
      }));

    const caseMapped = caseAuditRows.map((row) => ({
      id: `case-${row._id}`,
      source: 'CaseAudit',
      xID: row.performedByXID || 'UNKNOWN',
      action: row.actionType,
      description: row.description,
      timestamp: row.timestamp,
      metadata: row.metadata || {},
    }));

    const data = [...caseMapped, ...authMapped]
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      .slice(offset, offset + limit);

    return res.json({
      success: true,
      count: data.length,
      data,
      pagination: {
        page,
        limit,
        total,
        hasNextPage: (page * limit) < total,
      },
    });
  } catch (error) {
    log.error('[ADMIN] Error fetching firm settings activity:', error);
    return res.status(500).json({
      success: false,
      message: 'Error fetching firm settings activity',
      error: error.message,
    });
  }
};

const getSettingsAudit = async (req, res) => {
  try {
    const tenantId = req.user?.firmId;
    if (!tenantId) {
      return res.status(403).json({ success: false, message: 'Firm context is required' });
    }

    const { page = 1, limit = 50, key } = req.query || {};
    const result = await listSettingsAudit({
      tenantId,
      settingsKey: key || null,
      page,
      limit,
    });

    return res.json({
      success: true,
      data: result.items,
      pagination: {
        page: result.page,
        limit: result.limit,
        total: result.total,
        hasNextPage: (result.page * result.limit) < result.total,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Error fetching settings audit',
      error: error.message,
    });
  }
};

/**
 * Get firm storage configuration (Admin only)
 * GET /api/admin/storage
 */
const getStorageConfig = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const firm = await Firm.findById(ownershipFirmId).select('storage firmId name');

    if (!firm) {
      return res.status(404).json({
        success: false,
        message: 'Firm not found',
      });
    }

    res.json({
      success: true,
      data: {
        ...(firm.storage || { mode: 'docketra_managed', provider: null }),
        capabilities: {
          externalStorageEnabled: isExternalStorageEnabled(),
        },
      },
    });
  } catch (error) {
    log.error('[ADMIN] Error fetching storage config:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching storage configuration',
      error: error.message,
    });
  }
};

/**
 * Update firm storage configuration (Admin only)
 * PUT /api/admin/storage
 */
const updateStorageConfig = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    const { mode, provider, google = {}, onedrive = {} } = req.body || {};

    if (!ownershipFirmId) return;

    const firm = await Firm.findById(ownershipFirmId);
    if (!firm) {
      return res.status(404).json({
        success: false,
        message: 'Firm not found',
      });
    }

    const previousStorage = {
      mode: firm.storage?.mode || DEFAULT_STORAGE_MODE,
      provider: firm.storage?.provider || null,
    };
    const storageConfig = firm.storage || {};
    const newMode = mode || storageConfig.mode || DEFAULT_STORAGE_MODE;

    if (newMode === 'firm_connected') {
      if (!isExternalStorageEnabled()) {
        return res.status(403).json({
          success: false,
          message: 'External storage is disabled in this environment. Docketra-managed storage remains active.',
          code: 'EXTERNAL_STORAGE_DISABLED',
        });
      }

      if (!provider) {
        return res.status(400).json({
          success: false,
          message: 'Provider is required when storage mode is firm_connected',
        });
      }

      storageConfig.mode = 'firm_connected';
      storageConfig.provider = provider;

      if (provider === 'google_drive') {
        storageConfig.google = {
          ...(storageConfig.google || {}),
          ...google,
        };
      } else if (provider === 'onedrive') {
        storageConfig.onedrive = {
          ...(storageConfig.onedrive || {}),
          ...onedrive,
        };
      }
    } else {
      storageConfig.mode = DEFAULT_STORAGE_MODE;
      storageConfig.provider = null;
    }

    firm.storage = storageConfig;
    await firm.save();

    await logAdminAction({
      adminXID: req.user?.xID,
      actionType: 'STORAGE_CONFIGURATION_UPDATED',
      targetFirmId: firm.firmId,
      metadata: {
        mode: firm.storage.mode,
        provider: firm.storage.provider,
      },
      req,
    });
    await writeSettingsAudit({
      req,
      settingsKey: 'storage-config',
      action: 'CONFIG_CHANGED',
      oldDoc: previousStorage,
      newDoc: {
        mode: firm.storage.mode,
        provider: firm.storage.provider,
      },
      metadata: { source: 'admin.updateStorageConfig' },
      dedupeKey: 'storage-config-update',
    });

    await settingsAuditService.logIntegrationChange({
      firmId: req.user?.firmId,
      action: 'INTEGRATION_SETTINGS_UPDATED',
      entityType: 'firm.storage',
      entityId: firm.firmId,
      performedBy: req.user?.xID,
      performedByRole: req.user?.role,
      before: previousStorage,
      after: {
        mode: firm.storage.mode,
        provider: firm.storage.provider,
      },
      metadata: {
        source: 'admin.controller.updateStorageConfig',
      },
    });

    res.json({
      success: true,
      message: 'Storage configuration updated',
      data: firm.storage,
    });
  } catch (error) {
    log.error('[ADMIN] Error updating storage config:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating storage configuration',
      error: error.message,
    });
  }
};

/**
 * Disconnect firm storage (revert to Docketra-managed)
 * POST /api/admin/storage/disconnect
 */
const disconnectStorage = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);

    if (!ownershipFirmId) return;

    const firm = await Firm.findById(ownershipFirmId);
    if (!firm) {
      return res.status(404).json({
        success: false,
        message: 'Firm not found',
      });
    }

    const previousStorage = {
      mode: firm.storage?.mode || DEFAULT_STORAGE_MODE,
      provider: firm.storage?.provider || null,
    };
    firm.storage = {
      mode: 'docketra_managed',
      provider: null,
      google: {},
      onedrive: {},
    };

    await firm.save();

    await logAdminAction({
      adminXID: req.user?.xID,
      actionType: 'STORAGE_CONFIGURATION_DISCONNECTED',
      targetFirmId: firm.firmId,
      metadata: {},
      req,
    });
    await writeSettingsAudit({
      req,
      settingsKey: 'storage-config',
      action: 'CONFIG_CHANGED',
      oldDoc: previousStorage,
      newDoc: { mode: 'docketra_managed', provider: null },
      metadata: { source: 'admin.disconnectStorage' },
      dedupeKey: 'storage-config-disconnect',
    });

    await settingsAuditService.logIntegrationChange({
      firmId: req.user?.firmId,
      action: 'INTEGRATION_DISCONNECTED',
      entityType: 'firm.storage',
      entityId: firm.firmId,
      performedBy: req.user?.xID,
      performedByRole: req.user?.role,
      before: previousStorage,
      after: {
        mode: firm.storage.mode,
        provider: firm.storage.provider,
      },
      metadata: {
        source: 'admin.controller.disconnectStorage',
      },
    });

    res.json({
      success: true,
      message: 'Storage disconnected. Docketra-managed storage is now active.',
      data: firm.storage,
    });
  } catch (error) {
    log.error('[ADMIN] Error disconnecting storage:', error);
    res.status(500).json({
      success: false,
      message: 'Error disconnecting storage',
      error: error.message,
    });
  }
};

const getSystemDiagnostics = async (req, res) => {
  try {
    const diagnostics = await getDiagnosticsSnapshot();
    return res.json({
      success: true,
      data: diagnostics,
    });
  } catch (error) {
    log.error('[ADMIN] Failed to load system diagnostics:', error);
    return res.status(500).json({
      success: false,
      code: 'DIAGNOSTICS_FAILED',
      message: 'Failed to load system diagnostics',
    });
  }
};

const restoreUser = async (req, res) => {
  try {
    const clauses = [];
    if (mongoose.Types.ObjectId.isValid(req.params.id)) {
      clauses.push({ _id: req.params.id });
    }
    clauses.push({ xID: req.params.id });
    const restored = await restoreDocument({
      model: User,
      filter: { firmId: req.firmId, $or: clauses },
      req,
    });
    if (!restored) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    return res.json({ success: true, data: restored, message: 'User restored' });
  } catch (error) {
    log.error('[ADMIN] Failed to restore user', error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to restore user',
    });
  }
};

const restoreClient = async (req, res) => {
  try {
    const clauses = [];
    if (mongoose.Types.ObjectId.isValid(req.params.id)) {
      clauses.push({ _id: req.params.id });
    }
    clauses.push({ clientId: req.params.id });
    const restored = await restoreDocument({
      model: Client,
      filter: { firmId: req.firmId, $or: clauses },
      req,
    });
    if (!restored) {
      return res.status(404).json({ success: false, message: 'Client not found' });
    }
    return res.json({ success: true, data: restored, message: 'Client restored' });
  } catch (error) {
    log.error('[ADMIN] Failed to restore client', error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to restore client',
    });
  }
};

const restoreCase = async (req, res) => {
  try {
    const clauses = [];
    if (mongoose.Types.ObjectId.isValid(req.params.id)) {
      clauses.push({ _id: req.params.id });
    }
    clauses.push({ caseNumber: req.params.id }, { caseId: req.params.id });
    const restored = await restoreDocument({
      model: Case,
      filter: { firmId: req.firmId, $or: clauses },
      req,
    });
    if (!restored) {
      return res.status(404).json({ success: false, message: 'Case not found' });
    }
    return res.json({ success: true, data: restored, message: 'Case restored' });
  } catch (error) {
    log.error('[ADMIN] Failed to restore case', error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to restore case',
    });
  }
};

const restoreTask = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid task id' });
    }
    const restored = await restoreDocument({
      model: Task,
      filter: { _id: req.params.id, firmId: req.firmId },
      req,
    });
    if (!restored) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }
    return res.json({ success: true, data: restored, message: 'Task restored' });
  } catch (error) {
    log.error('[ADMIN] Failed to restore task', error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to restore task',
    });
  }
};


const normalizeHierarchyRole = (role) => String(role || 'USER').trim().toUpperCase();

const toHierarchyUserNode = (user) => ({
  id: String(user._id),
  xID: user.xID || null,
  name: user.name || '',
  email: user.email || '',
  role: normalizeHierarchyRole(user.role),
  status: user.status || null,
  isActive: Boolean(user.isActive),
  department: user.department || null,
  phoneNumber: user.phoneNumber || null,
  primaryAdminId: normalizeId(user.primaryAdminId),
  adminId: normalizeId(user.adminId),
  managerId: normalizeId(user.managerId),
  reportsTo: normalizeId(user.reportsTo || user.reportsToUserId || user.managerId),
});

const resolveHierarchyFirmFilter = async (req) => {
  const candidateFirmIds = [
    req.firmId,
    req.ownershipFirmId,
    req.user?.firmId,
    req.tenant?.id,
    req.firm?.id,
    req.firm?.ownershipFirmId,
  ].filter(Boolean);

  const primaryCandidate = candidateFirmIds[0];
  if (primaryCandidate && mongoose.Types.ObjectId.isValid(String(primaryCandidate))) {
    try {
      const { resolveCanonicalTenantFromFirmId } = require('../services/tenantIdentity.service');
      const canonicalContext = await resolveCanonicalTenantFromFirmId(primaryCandidate);
      if (canonicalContext?.tenantId) candidateFirmIds.push(canonicalContext.tenantId);
      if (canonicalContext?.ownershipFirmId) candidateFirmIds.push(canonicalContext.ownershipFirmId);
      if (canonicalContext?.legacyFirmId) candidateFirmIds.push(canonicalContext.legacyFirmId);
    } catch (err) {
      log.warn('[ADMIN] resolveCanonicalTenantFromFirmId failed in hierarchy filter', err);
    }
  }

  const uniqueFirmIdStrings = [...new Set(candidateFirmIds.map((id) => String(id)))];
  const objectIds = uniqueFirmIdStrings
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (uniqueFirmIdStrings.length > 0) {
    return { $in: [...uniqueFirmIdStrings, ...objectIds] };
  }
  return req.user?.firmId;
};

const getHierarchyTree = async (req, res) => {
  try {
    const firmFilter = await resolveHierarchyFirmFilter(req);
    const users = await User.find({
      firmId: firmFilter,
      status: { $ne: 'deleted' },
    })
      .select('_id xID name email role department phoneNumber status isActive isPrimaryAdmin primaryAdminId adminId managerId reportsTo reportsToUserId')
      .lean();

    const primaryAdminDoc = users.find((user) => normalizeHierarchyRole(user.role) === 'PRIMARY_ADMIN' && String(user._id) === String(req.user?._id))
      || users.find((user) => normalizeHierarchyRole(user.role) === 'PRIMARY_ADMIN')
      || users.find((user) => Boolean(user.isPrimaryAdmin))
      || (normalizeHierarchyRole(req.user?.role) === 'PRIMARY_ADMIN' ? users.find((u) => String(u._id) === String(req.user?._id)) : null)
      || users.find((user) => normalizeHierarchyRole(user.role) === 'ADMIN')
      || users[0]
      || null;

    const primaryAdmin = primaryAdminDoc ? {
      ...toHierarchyUserNode(primaryAdminDoc),
      role: 'PRIMARY_ADMIN',
    } : null;

    const tree = {
      primaryAdmin,
      admins: [],
      unassignedUsers: [],
      stats: {
        totalMembers: users.length,
        adminsCount: 0,
        managersCount: 0,
        usersCount: 0,
        unassignedCount: 0,
      },
    };

    if (!primaryAdmin) {
      return res.json({ success: true, data: tree });
    }

    const userNodes = users
      .filter((user) => String(user._id) !== String(primaryAdminDoc._id))
      .map(toHierarchyUserNode);

    const admins = userNodes.filter((node) => node.role === 'ADMIN');
    const managers = userNodes.filter((node) => node.role === 'MANAGER');
    const usersOnly = userNodes.filter((node) => node.role === 'USER');

    tree.stats.adminsCount = admins.length;
    tree.stats.managersCount = managers.length;
    tree.stats.usersCount = usersOnly.length;

    const adminsById = new Map(admins.map((admin) => [admin.id, { ...admin, managers: [], users: [] }]));
    const managersById = new Map(managers.map((manager) => [manager.id, { ...manager, users: [] }]));

    managersById.forEach((manager) => {
      const admin = manager.adminId ? adminsById.get(manager.adminId) : null;
      if (admin) {
        admin.managers.push(manager);
      } else {
        tree.unassignedUsers.push(manager);
      }
    });

    usersOnly.forEach((user) => {
      if (user.managerId) {
        const manager = managersById.get(user.managerId);
        if (manager) {
          manager.users.push(user);
          return;
        }
      }

      if (user.adminId) {
        const admin = adminsById.get(user.adminId);
        if (admin) {
          admin.users.push(user);
          return;
        }
      }

      tree.unassignedUsers.push(user);
    });

    const adminsList = Array.from(adminsById.values());

    adminsList.forEach((adm) => {
      const managerUsersCount = (adm.managers || []).reduce((acc, m) => acc + (m.users?.length || 0), 0);
      adm.directReportsCount = (adm.managers?.length || 0) + (adm.users?.length || 0);
      adm.totalReportsCount = adm.directReportsCount + managerUsersCount;
      (adm.managers || []).forEach((mgr) => {
        mgr.directReportsCount = mgr.users?.length || 0;
        mgr.totalReportsCount = mgr.directReportsCount;
      });
    });

    if (primaryAdmin) {
      primaryAdmin.directReportsCount = adminsList.length;
      primaryAdmin.totalReportsCount = Math.max(0, users.length - 1);
    }

    tree.admins = adminsList;
    tree.stats.unassignedCount = tree.unassignedUsers.length;

    return res.json({ success: true, data: tree });
  } catch (error) {
    log.error('[ADMIN] Failed to get hierarchy tree', error);
    return res.status(error?.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to load hierarchy',
    });
  }
};

const updateUserHierarchy = async (req, res) => {
  try {
    assertPrimaryAdmin(req.user);

    const lookup = [
      { xID: String(req.params.id || '').toUpperCase() },
    ];
    if (mongoose.Types.ObjectId.isValid(req.params.id)) {
      lookup.push({ _id: req.params.id });
    }

    const firmFilter = await resolveHierarchyFirmFilter(req);
    const target = await User.findOne({
      firmId: firmFilter,
      status: { $ne: 'deleted' },
      $or: lookup,
    });

    if (!target) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const role = normalizeHierarchyRole(target.role);
    const requestedAdminId = req.body?.adminId === undefined ? target.adminId : normalizeId(req.body?.adminId);
    const requestedManagerId = req.body?.managerId === undefined ? target.managerId : normalizeId(req.body?.managerId);

    const primaryAdminId = role === 'PRIMARY_ADMIN'
      ? null
      : (normalizeId(target.primaryAdminId) || normalizeId(req.user?._id));

    const hierarchyError = getTagValidationError({
      role,
      primaryAdminId,
      adminId: requestedAdminId,
      managerId: requestedManagerId,
    });

    if (hierarchyError) {
      return res.status(400).json({ success: false, message: hierarchyError });
    }

    const refIds = [requestedAdminId, requestedManagerId].filter(Boolean);
    const referenced = refIds.length
      ? await User.find({ _id: { $in: refIds }, firmId: firmFilter, status: { $ne: 'deleted' } })
        .select('_id role adminId')
        .lean()
      : [];
    const refById = new Map(referenced.map((entry) => [String(entry._id), entry]));

    if (requestedAdminId) {
      const adminUser = refById.get(String(requestedAdminId));
      if (!adminUser || normalizeHierarchyRole(adminUser.role) !== 'ADMIN') {
        return res.status(400).json({ success: false, message: 'adminId must reference an ADMIN in the same firm' });
      }
    }

    if (requestedManagerId) {
      const managerUser = refById.get(String(requestedManagerId));
      if (!managerUser || normalizeHierarchyRole(managerUser.role) !== 'MANAGER') {
        return res.status(400).json({ success: false, message: 'managerId must reference a MANAGER in the same firm' });
      }
      if (requestedAdminId && normalizeId(managerUser.adminId) !== normalizeId(requestedAdminId)) {
        return res.status(400).json({ success: false, message: 'managerId must belong to the selected adminId' });
      }
    }

    if (role === 'PRIMARY_ADMIN') {
      target.adminId = null;
      target.managerId = null;
      target.reportsToUserId = null;
    } else if (role === 'ADMIN') {
      target.adminId = null;
      target.managerId = null;
      target.reportsToUserId = null;
    } else if (role === 'MANAGER') {
      target.adminId = requestedAdminId || null;
      target.managerId = null;
      target.reportsToUserId = null;
    } else {
      target.adminId = requestedAdminId || null;
      target.managerId = requestedManagerId || null;
      target.reportsToUserId = target.managerId || null;
    }

    await target.save();

    await logAuditEvent({
      firmId: req.user?.firmId,
      actorId: req.user?._id,
      targetId: target._id,
      action: 'HIERARCHY_UPDATED',
      metadata: {
        adminId: target.adminId,
        managerId: target.managerId,
      },
    });

    return res.json({ success: true, data: toHierarchyUserNode(target) });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message || 'Failed to update hierarchy',
    });
  }
};

const getAdminAuditLogs = async (req, res) => {
  try {
    const result = await getAuditLogs({
      firmId: req.user?.firmId,
      userId: req.query?.userId,
      actor: req.query?.actor,
      action: req.query?.action,
      actionType: req.query?.actionType,
      module: req.query?.module,
      startDate: req.query?.startDate,
      endDate: req.query?.endDate,
      targetEntity: req.query?.targetEntity,
      severity: req.query?.severity,
      page: req.query?.page,
      limit: req.query?.limit,
    });

    return res.json({ success: true, ...result });
  } catch (error) {
    return res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Failed to fetch audit logs',
    });
  }
};

const getRetentionPreview = async (req, res) => {
  try {
    const data = await buildDiagnostics();
    return res.json({ success: true, data });
  } catch (error) {
    log.error('[ADMIN] Failed to build retention preview', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to build retention preview',
      error: error.message,
    });
  }
};

const getFirmPlan = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const firm = await Firm.findById(ownershipFirmId);
    if (!firm) {
      return res.status(404).json({ success: false, message: 'Firm not found' });
    }

    const tenantId = req.user?.firmId || firm.firmId;
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    // ⚡ Bolt: Group independent database queries concurrently
    // 💡 What: Merged the sequential Case.countDocuments query into the preceding Promise.all array.
    // 🎯 Why: Identifying and eliminating unnecessary sequential database queries by grouping them into a single Promise.all array executes them concurrently, reducing overall network latency.
    // 📊 Impact: Eliminates 1 sequential network roundtrip for getTenantDetails.
    const [usersCount, clientsCount, monthlyDocketsCount] = await Promise.all([
      User.countDocuments({ firmId: firm._id, status: { $ne: 'deleted' } }).catch(() => 0),
      clientRepository.count(tenantId, {
        isActive: true,
        isSystemClient: { $ne: true },
        isDefaultClient: { $ne: true },
      }).catch(() => 0),
      Case.countDocuments({
        firmId: tenantId,
        createdAt: { $gte: startOfMonth },
      }).catch(() => 0),
    ]);

    const storageMode = firm.storage?.mode || 'docketra_managed';
    const isGoogleConnected = storageMode === 'firm_connected' && firm.storage?.provider === 'google_drive';
    const traineeShieldActive = Boolean(firm.settings?.firm?.restrictTraineeDownloads);

    const rawPlan = String(firm.plan || 'pilot').toLowerCase();
    const isEarlyPioneer = isFirmPioneerCohort(firm);
    const isActiveUnlimitedPilot = isEarlyPioneer || isFirmUnlimitedPilot(firm) || (rawPlan === 'pilot' && isFirmGrantUnexpired(firm));
    const isExpiredPilot = rawPlan === 'pilot' && !isActiveUnlimitedPilot;
    const currentPlan = isActiveUnlimitedPilot ? PIONEER_COHORT_CONFIG.plan : (isExpiredPilot ? 'pilot' : rawPlan);

    let maxSeats = null;
    let maxClients = null;
    if (isActiveUnlimitedPilot) {
      maxSeats = (firm.maxUsers !== undefined && firm.maxUsers !== null && !isFirmUnlimitedPilot(firm))
        ? Number(firm.maxUsers)
        : PIONEER_COHORT_CONFIG.maxUsers; // null = Unlimited
      maxClients = null;
    } else if (currentPlan === 'growth') {
      maxSeats = firm.maxUsers ?? 12;
      maxClients = 150;
    } else if (currentPlan === 'starter') {
      maxSeats = firm.maxUsers ?? 5;
      maxClients = 50;
    } else if (currentPlan === 'pro' || currentPlan === 'professional' || currentPlan === 'enterprise') {
      maxSeats = firm.maxUsers ?? 25;
      maxClients = null;
    } else {
      maxSeats = firm.maxUsers ?? 2;
      maxClients = 5;
    }

    const limits = {
      maxSeats,
      maxClients,
      maxDocketsMonthly: isExpiredPilot ? 15 : null,
    };

    const resolvedTierName = isActiveUnlimitedPilot
      ? PIONEER_COHORT_CONFIG.tierName
      : (isExpiredPilot
        ? 'Free Sandbox Pilot'
        : (currentPlan === 'growth'
          ? 'Growth Tier'
          : (currentPlan === 'starter'
            ? 'Starter Tier'
            : (currentPlan === 'pro' || currentPlan === 'professional' ? 'Pro Tier' : currentPlan.toUpperCase()))));

    return res.json({
      success: true,
      data: {
        plan: currentPlan,
        tierName: resolvedTierName,
        isPilot: rawPlan === 'pilot' || isActiveUnlimitedPilot,
        isPioneerCohort: isActiveUnlimitedPilot,
        subscriptionExpiresAt: firm.subscriptionExpiresAt || null,
        limits,
        currentUsage: {
          usersCount,
          clientsCount,
          monthlyDocketsCount,
        },
        sovereignStatus: {
          isGoogleDriveConnected: isGoogleConnected,
          isBoundaryVerified: isGoogleConnected,
          externalFilesAccessible: 0,
          traineeLaptopShield: traineeShieldActive,
        },
        upgradeOptions: [
          {
            tier: 'starter',
            name: 'Starter Tier',
            badge: 'Coming Soon',
            comingSoon: true,
            annualPrice: null,
            monthlyPrice: null,
            maxSeats: 5,
            maxClients: 50,
            dockets: 'Unlimited',
            description: 'Up to 5 team seats, 50 active clients, and unlimited dockets with 100% Google Drive BYOS custody.',
          },
          {
            tier: 'growth',
            name: 'Growth Tier',
            badge: 'Coming Soon',
            comingSoon: true,
            annualPrice: null,
            monthlyPrice: null,
            maxSeats: 12,
            maxClients: 150,
            dockets: 'Unlimited',
            description: 'Up to 12 team seats, 150 active clients, unlimited dockets, shared department queues, and SQC-1 workflows.',
          },
          {
            tier: 'pro',
            name: 'Pro Tier',
            badge: 'Coming Soon',
            comingSoon: true,
            annualPrice: null,
            monthlyPrice: null,
            maxSeats: 25,
            maxClients: null,
            dockets: 'Unlimited',
            description: 'Up to 25 team seats, unlimited active clients and dockets, custom roles, and multi-partner DSC routing.',
          },
        ],
      },
    });
  } catch (error) {
    log.error('ADMIN_FETCH_FIRM_PLAN_ERROR', { message: error.message, stack: error.stack });
    return res.status(500).json({ success: false, message: 'Failed to load firm plan' });
  }
};

const upgradeFirmPlan = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const firm = await Firm.findById(ownershipFirmId);
    if (!firm) {
      return res.status(404).json({ success: false, message: 'Firm not found' });
    }

    const requestedPlan = String(req.body?.plan || '').toLowerCase();
    if (!['starter', 'growth', 'professional'].includes(requestedPlan)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid plan upgrade target. Allowed: starter, growth, professional.',
      });
    }

    const previousPlan = firm.plan || 'pilot';
    firm.plan = requestedPlan;
    if (requestedPlan === 'growth') {
      firm.maxUsers = Math.max(Number(firm.maxUsers) || 0, 12);
    } else if (requestedPlan === 'starter') {
      firm.maxUsers = Math.max(Number(firm.maxUsers) || 0, 5);
    } else if (requestedPlan === 'professional') {
      firm.maxUsers = Math.max(Number(firm.maxUsers) || 0, 25);
    }
    firm.subscriptionStatus = 'ACTIVE';

    await firm.save();

    await safeAuditLog({
      actionType: 'WORKSPACE_PLAN_UPGRADED',
      xID: req.user?.xID,
      firmId: firm.firmId,
      userId: req.user?._id,
      description: `Workspace upgraded from ${previousPlan} to ${requestedPlan} (Friction-Free Sovereign Conversion)`,
      performedBy: req.user?.email,
      ipAddress: req.ip,
      userAgent: req.get?.('user-agent') || 'system',
      metadata: { previousPlan, upgradedPlan: requestedPlan, maxUsers: firm.maxUsers },
      timestamp: new Date(),
    });

    return res.json({
      success: true,
      message: `Successfully upgraded workspace to ${requestedPlan === 'growth' ? 'Growth Tier' : (requestedPlan === 'starter' ? 'Starter Tier' : 'Pro Tier')}. All Google Drive files, client dockets, and configurations remain 100% in your custody.`,
      data: {
        plan: firm.plan,
        maxUsers: firm.maxUsers,
      },
    });
  } catch (error) {
    log.error('ADMIN_UPGRADE_FIRM_PLAN_ERROR', { message: error.message, stack: error.stack });
    return res.status(500).json({ success: false, message: 'Failed to upgrade workspace plan' });
  }
};

const TRAINEE_SHIELD_OTP_PURPOSE = 'trainee_shield_change';

const sendTraineeShieldOtp = async (req, res) => {
  try {
    assertPrimaryAdmin(req.user);
    const { xID } = req.params;
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const user = await User.findOne({
      xID: xID.toUpperCase(),
      firmId: ownershipFirmId,
    });

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const partnerEmail = String(req.user?.primary_email || req.user?.email || '').trim().toLowerCase();
    if (!partnerEmail) {
      return res.status(400).json({ success: false, message: 'Primary Admin email is required for OTP authorization' });
    }

    const otpResult = await sendOtp({
      email: partnerEmail,
      purpose: TRAINEE_SHIELD_OTP_PURPOSE,
    });

    return res.json({
      success: true,
      message: 'OTP sent to your registered partner email for Trainee Laptop Shield authorization',
      data: {
        identifier: partnerEmail.replace(/^(.)(.*)(@.*)$/, '$1***$3'),
        expiresAt: otpResult.expiresAt,
      },
    });
  } catch (error) {
    log.error('[ADMIN] Failed to send Trainee Laptop Shield OTP:', error);
    const statusCode = error.message === 'OTP_RATE_LIMITED' ? 429 : 400;
    return res.status(statusCode).json({
      success: false,
      message: error.message === 'OTP_RATE_LIMITED' ? 'Please wait before requesting another OTP.' : (error.message || 'Error sending OTP'),
    });
  }
};

const updateUserTraineeShield = async (req, res) => {
  try {
    assertPrimaryAdmin(req.user);
    const { xID } = req.params;
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const user = await User.findOne({
      xID: xID.toUpperCase(),
      firmId: ownershipFirmId,
    });

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const partnerEmail = String(req.user?.primary_email || req.user?.email || '').trim().toLowerCase();
    const otp = String(req.body?.otp || '').trim();
    const verificationToken = String(req.headers['x-otp-token'] || req.body?.verificationToken || '').trim();

    if (!otp && !verificationToken) {
      return res.status(400).json({ success: false, message: 'OTP is required to update Trainee Laptop Shield' });
    }

    if (otp) {
      await verifyOtp({
        identifier: partnerEmail,
        code: otp,
        purpose: TRAINEE_SHIELD_OTP_PURPOSE,
      });
    }

    const { enabled } = req.body;
    const previous = user.traineeLaptopShield;
    user.traineeLaptopShield = enabled === null || enabled === undefined ? null : Boolean(enabled);
    await user.save();

    await logAuditEvent({
      firmId: ownershipFirmId,
      actorId: req.user?._id,
      targetId: user._id,
      action: 'TRAINEE_SHIELD_UPDATED',
      metadata: {
        xID: user.xID,
        userName: user.name,
        previous,
        next: user.traineeLaptopShield,
        status: user.traineeLaptopShield === true ? 'STRICTLY_SHIELDED' : (user.traineeLaptopShield === false ? 'EXEMPT' : 'FIRM_DEFAULT'),
      },
    });

    return res.json({
      success: true,
      message: 'Trainee Laptop Shield setting saved successfully for user',
      data: {
        xID: user.xID,
        traineeLaptopShield: user.traineeLaptopShield,
      },
    });
  } catch (error) {
    log.error('[ADMIN] Failed to update Trainee Laptop Shield:', error);
    return res.status(400).json({
      success: false,
      message: error.message === 'OTP_INVALID'
        ? 'Invalid OTP code. Please try again.'
        : error.message === 'OTP_EXPIRED'
          ? 'OTP has expired. Please request a new code.'
          : (error.message || 'Failed to update Trainee Laptop Shield setting'),
    });
  }
};

const exportWeeklyAuditCsv = async (req, res) => {
  try {
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const { startDate, endDate } = req.query || {};
    const items = await collectFirmWeeklyAuditLogs(ownershipFirmId, { startDate, endDate });
    const csv = generateAuditCsv(items);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="docketra-audit-log-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.send(csv);
  } catch (error) {
    log.error('ADMIN_EXPORT_AUDIT_CSV_ERROR', { message: error.message, stack: error.stack });
    return res.status(500).json({ success: false, message: 'Failed to export audit CSV' });
  }
};

const triggerWeeklyAuditDigest = async (req, res) => {
  try {
    assertPrimaryAdmin(req.user);
    const ownershipFirmId = resolveOwnershipFirmIdOrReject(req, res);
    if (!ownershipFirmId) return;

    const result = await sendWeeklyAuditDigestEmail(ownershipFirmId, { force: true });
    if (!result.success) {
      return res.status(400).json({ success: false, message: 'Could not send weekly audit digest', reason: result.reason });
    }

    return res.json({
      success: true,
      message: `Weekly audit summary CSV sent to Primary Admin email (${result.recipient})`,
      data: result,
    });
  } catch (error) {
    log.error('ADMIN_TRIGGER_WEEKLY_AUDIT_DIGEST_ERROR', { message: error.message, stack: error.stack });
    return res.status(500).json({ success: false, message: 'Failed to trigger weekly audit digest' });
  }
};

module.exports = {
  getAdminStats,
  resendInviteEmail: wrapWriteHandler(resendInviteEmail),
  sendUserPasswordReset: wrapWriteHandler(sendUserPasswordReset),
  getAllOpenCases,
  getAllPendingCases,
  getAllFiledCases,
  getAllResolvedCases,
  getHierarchyTree,
  updateUserHierarchy: wrapWriteHandler(updateUserHierarchy),
  updateRestrictedClients: wrapWriteHandler(updateRestrictedClients),
  updateQcSamplingRate: wrapWriteHandler(updateQcSamplingRate),
  sendTraineeShieldOtp: wrapWriteHandler(sendTraineeShieldOtp),
  updateUserTraineeShield: wrapWriteHandler(updateUserTraineeShield),
  exportWeeklyAuditCsv,
  triggerWeeklyAuditDigest: wrapWriteHandler(triggerWeeklyAuditDigest),
  getFirmSettings,
  getFirmSettingsActivity,
  getSettingsAudit,
  updateFirmSettings: wrapWriteHandler(updateFirmSettings),
  getCmsIntakeSettings,
  updateCmsIntakeSettings: wrapWriteHandler(updateCmsIntakeSettings),
  regenerateCmsIntakeApiKey: wrapWriteHandler(regenerateCmsIntakeApiKey),
  getStorageConfig,
  updateStorageConfig: wrapWriteHandler(updateStorageConfig),
  disconnectStorage: wrapWriteHandler(disconnectStorage),
  getSystemDiagnostics,
  restoreUser: wrapWriteHandler(restoreUser),
  restoreClient: wrapWriteHandler(restoreClient),
  restoreCase: wrapWriteHandler(restoreCase),
  restoreTask: wrapWriteHandler(restoreTask),
  getRetentionPreview,
  getAdminAuditLogs,
  getFirmPlan,
  upgradeFirmPlan: wrapWriteHandler(upgradeFirmPlan),
};
