const { randomUUID } = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User.model');
const Firm = require('../models/Firm.model');
const userRepository = require('../repositories/user.repository');
const wrapWriteHandler = require('../middleware/wrapWriteHandler');
const { assertFirmPlanCapacity, PlanLimitExceededError, PlanAdminLimitExceededError, assertCanDeleteUser, PrimaryAdminActionError } = require('../services/user.service');
const { incrementTenantMetric } = require('../services/tenantMetrics.service');
const { logSecurityAuditEvent, SECURITY_AUDIT_ACTIONS } = require('../services/securityAudit.service');
const { noteAdminPrivilegeChange } = require('../services/securityTelemetry.service');
const jwtService = require('../services/jwt.service');
const { generateFirmSlug } = require('../utils/firmSlug');
const { sendWelcomeEmail } = require('../services/email/sendWelcomeEmail');
const { normalizeRole } = require('../utils/role.utils');
const { assertPrimaryAdmin, canInviteRole, getTagValidationError, normalizeId } = require('../utils/hierarchy.utils');
const { logAuditEvent } = require('../services/adminActionAudit.service');
const log = require('../utils/log');
const settingsAuditService = require('../services/settingsAudit.service');
const onboardingAnalyticsService = require('../services/onboardingAnalytics.service');
const { buildPilotSubscriptionFields } = require('../constants/subscriptionPlans');

const resolveUserFirmScope = (req, res) => {
  if (normalizeRole(req.user?.role) === 'SUPER_ADMIN') return {};
  if (!req.user?.firmId) {
    res.status(403).json({
      success: false,
      message: 'Forbidden: firm context required',
    });
    return null;
  }
  return { firmId: req.user.firmId };
};

const buildUniqueFirmSlug = async (firmName, session) => {
  const baseSlug = generateFirmSlug(firmName) || `firm-${Date.now()}`;
  for (let index = 0; index < 20; index += 1) {
    const candidate = index === 0 ? baseSlug : `${baseSlug}-${index}`;
    // eslint-disable-next-line no-await-in-loop
    const existing = await Firm.findOne({ firmSlug: candidate }).session(session);
    if (!existing) return candidate;
  }
  throw new Error('FIRM_SLUG_GENERATION_FAILED');
};

const buildNextFirmIdentifier = async (session) => {
  const latestFirm = await Firm.findOne({ firmId: /^FIRM\d+$/ })
    .sort({ createdAt: -1 })
    .select('firmId')
    .session(session);
  const latestNumeric = Number(String(latestFirm?.firmId || '').replace('FIRM', '')) || 0;
  return `FIRM${String(latestNumeric + 1).padStart(3, '0')}`;
};

/**
 * User Controller
 * Handles all user-related business logic
 */

/**
 * Get all users
 */
const getUsers = async (req, res) => {
  try {
    const { page = 1, limit = 20, role, isActive } = req.query;
    const firmScope = resolveUserFirmScope(req, res);
    if (!firmScope) return;
    const query = { ...firmScope };
    if (role) query.role = role;
    if (isActive !== undefined) query.isActive = isActive === 'true';
    
    // ⚡ Bolt Performance Optimization:
    // Replaced concurrent countDocuments() and find() queries with a single find() using limit(limit + 1).
    // Impact: Eliminates an entire database count operation, reducing latency and DB load.
    const limitNum = parseInt(limit);
    const skipNum = (parseInt(page) - 1) * limitNum;

    const usersWithExtra = await User.find(query)
      .select('-passwordHash -passwordSetupTokenHash -passwordHistory')
      .skip(skipNum)
      .limit(limitNum + 1)
      .sort({ createdAt: -1 });

    const hasMore = usersWithExtra.length > limitNum;
    const users = hasMore ? usersWithExtra.slice(0, limitNum) : usersWithExtra;
    const total = hasMore ? skipNum + limitNum + 1 : skipNum + users.length;
    
    res.json({
      success: true,
      data: users,
      count: users.length,
      pagination: {
        page: parseInt(page),
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    log.error('Error fetching users:', error);
    res.status(500).json({
      success: false,
      error: 'Error fetching users',
    });
  }
};

/**
 * Get single user by ID
 */
const getUserById = async (req, res) => {
  try {
    const firmScope = resolveUserFirmScope(req, res);
    if (!firmScope) return;
    const user = await userRepository.findUserById(req.params.id, firmScope.firmId);
    
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      });
    }
    
    res.json({
      success: true,
      data: user.toSafeObject(),
    });
  } catch (error) {
    log.error('Error fetching user:', error);
    res.status(500).json({
      success: false,
      error: 'Error fetching user',
    });
  }
};

/**
 * Create new user
 */
const createUser = async (req, res) => {
  const requestId = req.requestId || randomUUID();
  req.requestId = requestId;
  const responseMeta = { requestId, firmId: req.user?.firmId || null };
  const safeUser = (userDoc) => {
    if (!userDoc) return null;
    if (typeof userDoc.toSafeObject === 'function') {
      return userDoc.toSafeObject();
    }
    return {
      _id: userDoc._id,
      name: userDoc.name,
      email: userDoc.email,
      role: userDoc.role,
      firmId: userDoc.firmId,
      defaultClientId: userDoc.defaultClientId,
      qcSamplingRate: userDoc.qcSamplingRate,
    };
  };

  try {
    const scope = resolveUserFirmScope(req, res);
    if (!scope || !scope.firmId) return;

    const { name, email, role, qcSamplingRate } = req.body;
    const requestedRole = normalizeRole(role || 'USER') || 'USER';
    if (requestedRole === 'SUPER_ADMIN' || requestedRole === 'PRIMARY_ADMIN' || !canInviteRole(req.user?.role, requestedRole)) {
      return res.status(403).json({
        success: false,
        error: 'You are not permitted to create a user with this role',
        ...responseMeta,
      });
    }

    // Check if user already exists
    const normalizedEmail = email.trim().toLowerCase();
    const existingUser = await User.findOne({
      firmId: scope.firmId,
      email: normalizedEmail,
      status: { $ne: 'deleted' },
    });
    if (existingUser) {
      if (role && normalizeRole(existingUser.role) !== requestedRole) {
        return res.status(409).json({
          success: false,
          error: 'User with this email already exists with a different role',
          existingRole: existingUser.role,
          ...responseMeta,
        });
      }

      return res.status(200).json({
        success: true,
        data: safeUser(existingUser),
        message: 'User already exists',
        idempotent: true,
        ...responseMeta,
      });
    }

    const inviterRole = normalizeRole(req.user?.role);
    let primaryAdminId = normalizeId(req.body?.primaryAdminId)
      || normalizeId(req.user?.primaryAdminId)
      || (inviterRole === 'PRIMARY_ADMIN' ? normalizeId(req.user?._id) : null);
    if (!primaryAdminId) {
      const firmPrimaryAdmin = await User.findOne({
        firmId: scope.firmId,
        role: 'PRIMARY_ADMIN',
        status: { $ne: 'deleted' },
      }).select('_id').lean();
      primaryAdminId = normalizeId(firmPrimaryAdmin?._id);
    }

    let adminId = inviterRole === 'ADMIN'
      ? normalizeId(req.user?._id)
      : (inviterRole === 'MANAGER' ? normalizeId(req.user?.adminId) : normalizeId(req.body?.adminId));
    let managerId = inviterRole === 'MANAGER'
      ? normalizeId(req.user?._id)
      : normalizeId(req.body?.managerId || req.body?.reportsToUserId);

    if (requestedRole === 'ADMIN') {
      adminId = null;
      managerId = null;
    } else if (requestedRole === 'MANAGER') {
      managerId = null;
    }

    const hierarchyError = getTagValidationError({
      role: requestedRole,
      primaryAdminId,
      adminId,
      managerId,
    });
    if (hierarchyError) {
      return res.status(400).json({
        success: false,
        error: hierarchyError,
        ...responseMeta,
      });
    }

    await assertFirmPlanCapacity({ firmId: scope.firmId, role: requestedRole });
    
    let parsedRate = null;
    if (qcSamplingRate !== undefined && qcSamplingRate !== null && qcSamplingRate !== '') {
      parsedRate = Math.round(Number(qcSamplingRate));
    }

    const user = new User({
      name,
      email: normalizedEmail,
      firmId: scope.firmId,
      role: requestedRole,
      primaryAdminId,
      adminId,
      managerId,
      qcSamplingRate: parsedRate,
      createdBy: req.user?._id || null,
    });
    
    await user.save();
    await incrementTenantMetric(scope.firmId, 'users').catch(() => null);
    
    res.status(201).json({
      success: true,
      data: safeUser(user),
      message: 'User created successfully',
      ...responseMeta,
    });
  } catch (error) {
    if (error instanceof PlanLimitExceededError || error instanceof PlanAdminLimitExceededError) {
      log.warn('Plan limit exceeded during user creation:', { reason: error.message });
      return res.status(403).json({
        success: false,
        error: error.code,
        message: 'Plan limit exceeded. Cannot create user.',
        ...responseMeta,
      });
    }
    log.error('Error creating user:', error);
    res.status(400).json({
      success: false,
      error: 'Error creating user',
      ...responseMeta,
    });
  }
};

/**
 * Update user
 *
 * NOTE: Role modifications are strictly forbidden in this endpoint to prevent
 * privilege escalation. Role changes must be performed exclusively via
 * PATCH /api/users/:id/role (guarded by requirePrimaryAdmin).
 */
const updateUser = async (req, res) => {
  try {
    const { name, isActive } = req.body;
    const firmScope = resolveUserFirmScope(req, res);
    if (!firmScope) return;
    const user = await userRepository.findUserById(req.params.id, firmScope.firmId);
    
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      });
    }

    if (name) user.name = name;
    if (isActive !== undefined) {
      if (isActive === false) {
        try {
          assertCanDeleteUser(user);
        } catch (guardError) {
          if (guardError instanceof PrimaryAdminActionError) {
            return res.status(403).json({
              success: false,
              error: guardError.message,
            });
          }
          throw guardError;
        }
      }
      user.isActive = isActive;
    }
    user.updatedBy = req.user?._id || null;
    
    await user.save();
    
    res.json({
      success: true,
      data: user.toSafeObject(),
      message: 'User updated successfully',
    });
  } catch (error) {
    log.error('Error updating user:', error);
    res.status(400).json({
      success: false,
      error: 'Error updating user',
    });
  }
};

/**
 * Delete user (soft delete by setting isActive to false)
 */
const deleteUser = async (req, res) => {
  try {
    const firmScope = resolveUserFirmScope(req, res);
    if (!firmScope) return;
    const user = await userRepository.findUserById(req.params.id, firmScope.firmId);
    
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      });
    }
    
    // PROTECTION: Prevent deactivation of primary admin and system users
    try {
      assertCanDeleteUser(user);
    } catch (guardError) {
      if (guardError instanceof PrimaryAdminActionError) {
        return res.status(403).json({
          success: false,
          error: guardError.message,
        });
      }
      throw guardError;
    }
    
    user.isActive = false;
    user.updatedBy = req.user?._id || null;
    await user.save();
    await logSecurityAuditEvent({
      req,
      action: SECURITY_AUDIT_ACTIONS.ADMIN_ACTION,
      resource: `users/${user._id.toString()}`,
      userId: req.user?._id || null,
      firmId: req.user?.firmId || null,
      xID: req.user?.xID || null,
      performedBy: req.user?.xID || req.user?._id?.toString?.() || 'SYSTEM',
      metadata: {
        targetUserId: user._id.toString(),
        operation: 'deactivate_user',
      },
      description: 'Admin deactivated a user account',
    }).catch(() => null);
    
    res.json({
      success: true,
      message: 'User deactivated successfully',
    });
  } catch (error) {
    log.error('Error deactivating user:', error);
    res.status(500).json({
      success: false,
      error: 'Error deactivating user',
    });
  }
};


const getCurrentUser = async (req, res) => {
  try {
    const userId = req.user?._id;
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    const user = await User.findById(userId)
      .select('name email primary_email isOnboarded')
      .lean();

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    return res.json({
      success: true,
      data: {
        name: user.name || '',
        email: user.email || user.primary_email || '',
        isOnboarded: Boolean(user.isOnboarded),
      },
    });
  } catch (error) {
    log.error('Unable to load profile:', error);
    return res.status(500).json({ success: false, message: 'Unable to load profile' });
  }
};

const completeTutorial = async (req, res) => {
  try {
    const userId = req.user?._id;
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    const status = String(req.body?.status || 'completed').trim().toLowerCase();
    const role = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : null;
    const stepIndexRaw = Number(req.body?.stepIndex);
    const safeStepIndex = Number.isFinite(stepIndexRaw) && stepIndexRaw >= 0 ? Math.floor(stepIndexRaw) : 0;
    const now = new Date();

    const updatePatch = {
      'tutorialState.seenAt': now,
      'tutorialState.role': role || null,
      'tutorialState.lastStepIndex': safeStepIndex,
    };

    if (status === 'skipped') {
      updatePatch['tutorialState.skippedAt'] = now;
    } else {
      updatePatch.tutorialCompletedAt = now;
      updatePatch['tutorialState.completedAt'] = now;
    }

    await User.updateOne(
      { _id: userId },
      { $set: updatePatch },
    );

    if (req.user?.firmId) {
      try {
        await onboardingAnalyticsService.createEvent({
          user: req.user,
          firmId: req.user.firmId,
          role: req.user?.role || role,
          eventName: status === 'skipped' ? 'welcome_tutorial_skipped' : 'welcome_tutorial_completed',
          metadata: { stepIndex: safeStepIndex },
        });
      } catch (analyticsError) {
        log.warn('[UserController] Non-blocking tutorial analytics write failed', {
          userId: req.user?._id?.toString?.() || String(req.user?._id || ''),
          message: analyticsError?.message,
        });
      }
    }

    return res.json({ success: true });
  } catch (error) {
    log.error('Unable to complete tutorial:', error);
    return res.status(400).json({ success: false, message: 'Unable to complete tutorial' });
  }
};

const completeProfile = async (req, res) => {
  const { name, firmName, phone } = req.body || {};
  const userId = req.user?._id;

  if (!userId) {
    return res.status(401).json({ success: false, message: 'Authentication required' });
  }
  if (!firmName || !phone) {
    return res.status(400).json({ success: false, message: 'firmName and phone are required' });
  }
  const normalizedPhone = String(phone).replace(/\D/g, '');
  if (!/^\d{10}$/.test(normalizedPhone)) {
    return res.status(400).json({ success: false, message: 'phone must be exactly 10 digits' });
  }

  const session = await mongoose.startSession();
  let updatedUser = null;
  let createdFirm = null;
  let onboardingCompletedNow = false;

  try {
    await session.withTransaction(async () => {
      const user = await User.findById(userId).session(session);
      if (!user) throw new Error('USER_NOT_FOUND');

      if (user.isOnboarded === true) {
        throw new Error('USER_ALREADY_ONBOARDED');
      }

      const firmSlug = await buildUniqueFirmSlug(firmName, session);
      const firmId = await buildNextFirmIdentifier(session);

      [createdFirm] = await Firm.create([{
        firmId,
        name: String(firmName).trim(),
        firmSlug,
        createdBy: user._id,
        storageProvider: 'docketra',
        source: 'SELF_SERVE',
        ...buildPilotSubscriptionFields(),
        status: 'active',
        storage: { mode: 'docketra_managed', provider: null },
        bootstrapStatus: 'PENDING',
      }], { session });

      if (name && String(name).trim()) {
        user.name = String(name).trim();
      }
      user.phoneNumber = normalizedPhone;
      user.firmId = createdFirm._id;
      user.isOnboarded = true;
      await user.save({ session });
      updatedUser = user;
      onboardingCompletedNow = true;
    });
  } catch (error) {
    const statusCode = error.message === 'USER_NOT_FOUND'
      ? 404
      : (error.message === 'USER_ALREADY_ONBOARDED' ? 409 : 400);

    if (statusCode === 400) {
      log.error('Error completing profile:', error);
      return res.status(statusCode).json({ success: false, message: 'Unable to complete profile' });
    }

    log.warn('Profile completion failed:', { reason: error.message });
    return res.status(statusCode).json({
      success: false,
      message: statusCode === 404 ? 'User not found' : 'User already onboarded'
    });
  } finally {
    await session.endSession();
  }

  const accessToken = jwtService.generateAccessToken({
    userId: updatedUser._id.toString(),
    xid: updatedUser.xid,
    role: updatedUser.role || 'Employee',
    firmId: updatedUser.firmId ? updatedUser.firmId.toString() : null,
    defaultClientId: updatedUser.defaultClientId ? updatedUser.defaultClientId.toString() : null,
  });

  const createAuthSessionService = require('../services/authSession.service');
  const { getSession } = require('../utils/getSession');
  const authSessionService = createAuthSessionService({
    models: {
      RefreshToken: require('../models/RefreshToken.model'),
      User: require('../models/User.model'),
    },
    utils: {
      getSession,
      isActiveStatus: (status) => status === 'active',
      noteRefreshTokenFailure: () => {},
      noteRefreshTokenUse: () => {},
      logAuthAudit: () => {},
      getFirmSlug: async () => createdFirm?.firmSlug || null,
      disconnectSocketsForUser: () => {},
      isSuperAdminRole: () => false,
      DEFAULT_FIRM_ID: 'PLATFORM',
      getSuperadminEnv: () => ({}),
      SUPERADMIN_USER_ID: () => null,
    },
    services: {
      jwtService,
    },
  });

  const { refreshToken } = await authSessionService.generateAndStoreRefreshToken({
    req,
    userId: updatedUser._id,
    firmId: updatedUser.firmId,
    scope: 'tenant',
  });

  authSessionService.setAuthCookies(res, {
    accessToken,
    refreshToken,
  });

  if (onboardingCompletedNow) {
    try {
      await sendWelcomeEmail({
        email: updatedUser.primary_email || updatedUser.email,
        name: updatedUser.name,
        xid: updatedUser.xid || updatedUser.xID,
        firmId: createdFirm?._id?.toString?.() || updatedUser.firmId?.toString?.(),
        firmSlug: createdFirm?.firmSlug || null,
        role: updatedUser.role,
        req,
      });
    } catch (emailError) {
      log.error('[ONBOARDING] Failed to send welcome email', {
        userId: updatedUser._id?.toString?.(),
        firmId: createdFirm?._id?.toString?.() || updatedUser.firmId?.toString?.(),
        error: emailError.message,
      });
    }
  }

  return res.json({
    success: true,
    firmSlug: createdFirm?.firmSlug || null,
    isOnboarded: true,
    data: {
      isOnboarded: true,
      firmId: updatedUser.firmId ? updatedUser.firmId.toString() : null,
      firmSlug: createdFirm?.firmSlug || null,
    },
  });
};



const ROLE_HIERARCHY = ['USER', 'MANAGER', 'ADMIN', 'PRIMARY_ADMIN', 'SUPER_ADMIN'];

const patchUserRole = async (req, res) => {
  try {
    assertPrimaryAdmin(req.user);
    const actorRole = normalizeRole(req.user?.role);
    const targetRole = normalizeRole(req.body?.role);
    const target = await User.findOne({ _id: req.params.id, firmId: req.user?.firmId, status: { $ne: 'deleted' } });
    if (!target) return res.status(404).json({ success: false, message: 'User not found' });
    if (normalizeId(req.user?._id) === normalizeId(target._id)) {
      return res.status(403).json({ success: false, message: 'Cannot modify your own role' });
    }

    if (!ROLE_HIERARCHY.includes(targetRole) || targetRole === 'SUPER_ADMIN') {
      return res.status(400).json({ success: false, message: 'Invalid target role' });
    }

    const targetCurrentRole = normalizeRole(target.role);
    if (targetRole === 'PRIMARY_ADMIN' && targetCurrentRole !== 'PRIMARY_ADMIN') {
      // ⚡ Bolt Performance Optimization:
      // 💡 What: Replaced User.findOne().select('_id') with User.exists()
      // 🎯 Why: findOne forces a full document hydration just to check existence, whereas exists() provides an O(1) early return upon the first match.
      // 📊 Impact: Faster query execution when checking for existing primary admin.
      const existingPrimary = await User.exists({
        firmId: req.user?.firmId,
        role: 'PRIMARY_ADMIN',
        status: { $ne: 'deleted' },
        _id: { $ne: target._id },
      });
      if (existingPrimary) {
        return res.status(409).json({ success: false, message: 'Firm already has a PRIMARY_ADMIN' });
      }
    }

    if (targetCurrentRole === 'PRIMARY_ADMIN' && targetRole !== 'PRIMARY_ADMIN') {
      return res.status(403).json({ success: false, message: 'PRIMARY_ADMIN cannot be demoted in this operation' });
    }

    if (ROLE_HIERARCHY.indexOf(targetRole) > ROLE_HIERARCHY.indexOf(actorRole)) {
      return res.status(403).json({ success: false, message: 'Role escalation above self is not allowed' });
    }

    target.role = targetRole;
    target.isPrimaryAdmin = targetRole === 'PRIMARY_ADMIN';
    if (targetRole === 'PRIMARY_ADMIN') {
      target.primaryAdminId = null;
      target.adminId = null;
      target.managerId = null;
      target.reportsToUserId = null;
    } else if (targetRole === 'ADMIN') {
      target.primaryAdminId = target.primaryAdminId || req.user?.primaryAdminId || req.user?._id || null;
      target.adminId = null;
      target.managerId = null;
      target.reportsToUserId = null;
    } else if (targetRole === 'MANAGER') {
      target.primaryAdminId = target.primaryAdminId || req.user?.primaryAdminId || req.user?._id || null;
      target.managerId = null;
      target.reportsToUserId = null;
    }
    await target.save();
    await logAuditEvent({
      firmId: req.user?.firmId,
      actorId: req.user?._id,
      targetId: target._id,
      action: 'ROLE_UPDATED',
      metadata: {
        role: target.role,
        primaryAdminId: target.primaryAdminId,
        adminId: target.adminId,
        managerId: target.managerId,
      },
    });
    await settingsAuditService.logRoleChange({
      firmId: req.user?.firmId,
      performedBy: req.user?.xID,
      performedByRole: req.user?.role,
      targetUserId: String(target._id),
      targetXID: target.xID,
      beforeRole: targetCurrentRole,
      afterRole: targetRole,
      metadata: {
        source: 'user.controller.patchUserRole',
      },
    });
    return res.json({ success: true, data: target.toSafeObject?.() || target });
  } catch (error) {
    log.error('Failed to update role:', error);
    return res.status(400).json({ success: false, message: 'Failed to update role' });
  }
};

const hasCircularManager = async (userId, reportsToUserId) => {
  let current = reportsToUserId;
  const visited = new Set([String(userId)]);
  while (current) {
    const key = String(current);
    if (visited.has(key)) return true;
    visited.add(key);
    // eslint-disable-next-line no-await-in-loop
    const node = await User.findById(current).select('reportsTo reportsToUserId managerId').lean();
    current = node?.reportsTo || node?.reportsToUserId || node?.managerId || null;
  }
  return false;
};

const resolveUserLookupFilter = (idOrXid, firmId) => {
  const raw = String(idOrXid || '').trim();
  const lookup = [{ xID: raw.toUpperCase() }];
  if (mongoose.Types.ObjectId.isValid(raw)) {
    lookup.push({ _id: raw });
  }
  return {
    firmId,
    status: { $ne: 'deleted' },
    $or: lookup,
  };
};

const patchUserReporting = async (req, res) => {
  try {
    const actorRole = normalizeRole(req.user?.role);
    if (!['PRIMARY_ADMIN', 'ADMIN'].includes(actorRole) && !req.user?.isPrimaryAdmin) {
      return res.status(403).json({ success: false, message: 'Admin access required to update reporting lines' });
    }

    const target = await User.findOne(resolveUserLookupFilter(req.params.id, req.user?.firmId));
    if (!target) return res.status(404).json({ success: false, message: 'User not found' });

    const role = normalizeRole(target.role);

    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'reportsTo')) {
      const requestedReportsTo = normalizeId(req.body?.reportsTo) || null;
      if (role === 'PRIMARY_ADMIN' && requestedReportsTo) {
        return res.status(400).json({ success: false, message: 'PRIMARY_ADMIN cannot report to another user' });
      }
      if (!requestedReportsTo) {
        target.reportsTo = null;
        target.reportsToUserId = target.managerId || null;
      } else {
        if (!mongoose.Types.ObjectId.isValid(requestedReportsTo)) {
          return res.status(400).json({ success: false, message: 'Invalid reporting manager ID' });
        }
        if (String(requestedReportsTo) === String(target._id)) {
          return res.status(400).json({ success: false, message: 'User cannot report to themselves' });
        }
        const managerUser = await User.findOne({
          _id: requestedReportsTo,
          firmId: req.user?.firmId,
          status: { $nin: ['deleted', 'disabled', 'suspended'] },
          isActive: { $ne: false },
        }).select('_id').lean();
        if (!managerUser) {
          return res.status(400).json({ success: false, message: 'Reporting manager must be an active user in the same firm' });
        }
        if (await hasCircularManager(target._id, managerUser._id)) {
          return res.status(400).json({ success: false, message: 'Circular reporting chain is not allowed' });
        }
        target.reportsTo = managerUser._id;
        target.reportsToUserId = managerUser._id;
      }

      await target.save();
      await logAuditEvent({
        firmId: req.user?.firmId,
        actorId: req.user?._id,
        targetId: target._id,
        action: 'HIERARCHY_UPDATED',
        metadata: {
          role: target.role,
          reportsTo: target.reportsTo,
        },
      });
      return res.json({ success: true, data: target.toSafeObject?.() || target });
    }

    assertPrimaryAdmin(req.user);

    const primaryAdminId = req.body?.primaryAdminId ?? target.primaryAdminId ?? null;
    const adminId = req.body?.adminId ?? target.adminId ?? null;
    const managerId = req.body?.managerId ?? req.body?.reportsToUserId ?? target.managerId ?? null;

    const hierarchyError = getTagValidationError({
      role,
      primaryAdminId,
      adminId,
      managerId,
    });
    if (hierarchyError) {
      return res.status(400).json({ success: false, message: hierarchyError });
    }

    if (managerId && await hasCircularManager(target._id, managerId)) {
      return res.status(400).json({ success: false, message: 'Circular reporting chain is not allowed' });
    }

    target.primaryAdminId = role === 'PRIMARY_ADMIN'
      ? null
      : (normalizeId(primaryAdminId) || normalizeId(req.user?.primaryAdminId) || normalizeId(req.user?._id) || null);
    target.adminId = role === 'ADMIN' ? null : adminId;
    target.managerId = role === 'PRIMARY_ADMIN' || role === 'ADMIN' || role === 'MANAGER' ? null : managerId;
    target.reportsToUserId = target.reportsTo || target.managerId || null;
    await target.save();
    await logAuditEvent({
      firmId: req.user?.firmId,
      actorId: req.user?._id,
      targetId: target._id,
      action: 'HIERARCHY_UPDATED',
      metadata: {
        role: target.role,
        primaryAdminId: target.primaryAdminId,
        adminId: target.adminId,
        managerId: target.managerId,
        reportsTo: target.reportsTo,
      },
    });
    return res.json({ success: true, data: target.toSafeObject?.() || target });
  } catch (error) {
    log.error('Failed to update reporting:', error);
    return res.status(400).json({ success: false, message: 'Failed to update reporting' });
  }
};

module.exports = {
  getCurrentUser,
  getUsers,
  getUserById,
  createUser: wrapWriteHandler(createUser),
  updateUser: wrapWriteHandler(updateUser),
  deleteUser: wrapWriteHandler(deleteUser),
  patchUserRole: wrapWriteHandler(patchUserRole),
  patchUserReporting: wrapWriteHandler(patchUserReporting),
  completeProfile: wrapWriteHandler(completeProfile),
  completeTutorial: wrapWriteHandler(completeTutorial),
};
