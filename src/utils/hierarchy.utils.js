const { normalizeRole, isPrimaryAdminActor } = require('./role.utils');

const INVITABLE_ROLE_MAP = {
  PRIMARY_ADMIN: ['ADMIN', 'MANAGER', 'USER'],
  ADMIN: ['MANAGER', 'USER'],
  MANAGER: ['USER'],
  USER: [],
};

const normalizeId = (value) => {
  if (!value) return null;
  return value.toString();
};

const canInviteRole = (inviterRole, targetRole) => {
  const normalizedInviterRole = normalizeRole(inviterRole);
  const normalizedTargetRole = normalizeRole(targetRole);
  return Boolean(INVITABLE_ROLE_MAP[normalizedInviterRole]?.includes(normalizedTargetRole));
};

const getTagValidationError = ({ role, primaryAdminId, adminId, managerId }) => {
  const normalizedRole = normalizeRole(role);
  const normalizedPrimaryAdminId = normalizeId(primaryAdminId);
  const normalizedAdminId = normalizeId(adminId);
  const normalizedManagerId = normalizeId(managerId);

  if (normalizedRole !== 'PRIMARY_ADMIN' && !normalizedPrimaryAdminId) {
    return 'primaryAdminId is required for non-primary-admin users';
  }

  if (normalizedRole === 'PRIMARY_ADMIN') {
    if (normalizedAdminId || normalizedManagerId) {
      return 'PRIMARY_ADMIN cannot have adminId or managerId';
    }
  }

  if (normalizedRole === 'ADMIN') {
    if (normalizedAdminId || normalizedManagerId) {
      return 'ADMIN cannot have adminId or managerId';
    }
  }

  if (normalizedRole === 'MANAGER' && normalizedManagerId) {
    return 'MANAGER cannot have managerId';
  }

  return null;
};

const assertPrimaryAdmin = (user) => {
  if (!isPrimaryAdminActor(user) && normalizeRole(user?.role) !== 'PRIMARY_ADMIN') {
    throw new Error('Only PRIMARY_ADMIN can perform this action');
  }
};

const coercePrimaryAdminCreationFields = (payload = {}) => {
  const normalizedRole = normalizeRole(payload.role);
  const coercedRole = normalizedRole === 'ADMIN' ? 'PRIMARY_ADMIN' : normalizedRole;
  return {
    ...payload,
    role: coercedRole || 'PRIMARY_ADMIN',
    primaryAdminId: null,
    isPrimaryAdmin: true,
  };
};

const INACTIVE_USER_STATUSES = new Set(['disabled', 'suspended', 'deleted', 'invited']);

const isUserActiveForReporting = (user) => {
  if (!user || typeof user !== 'object') return false;
  const status = String(user.status || '').trim().toLowerCase();
  if (status && INACTIVE_USER_STATUSES.has(status)) return false;
  if (user.isActive === false) return false;
  return true;
};

const sameFirmForReporting = (userA, userB) => {
  const firmA = normalizeId(userA?.firmId?._id || userA?.firmId);
  const firmB = normalizeId(userB?.firmId?._id || userB?.firmId);
  if (!firmA || !firmB) return true;
  return firmA === firmB;
};

/**
 * Resolve effective manager(s) for a user within a firm's active users list.
 * Precedence:
 * 1. Explicit `reportsTo` (or legacy `managerId`/`reportsToUserId`) if it points to an active user in the same firm.
 * 2. If `USER` (or `MANAGER`), route to active `ADMIN` user(s), or `PRIMARY_ADMIN` if no active `ADMIN` exists.
 * 3. If `ADMIN`, route to active `PRIMARY_ADMIN`.
 * Returns an array of effective manager User objects (empty for `PRIMARY_ADMIN` / `SUPER_ADMIN` or no eligible fallback).
 */
const resolveEffectiveManager = (user, firmUsers = []) => {
  if (!user || !Array.isArray(firmUsers) || firmUsers.length === 0) return [];
  const userId = normalizeId(user._id || user.id);
  const userRole = normalizeRole(user.role);

  if (userRole === 'SUPER_ADMIN') return [];

  const activeFirmUsers = firmUsers.filter((candidate) => (
    candidate
    && isUserActiveForReporting(candidate)
    && sameFirmForReporting(user, candidate)
  ));

  const explicitTargetId = normalizeId(user.reportsTo || user.managerId || user.reportsToUserId);
  if (explicitTargetId && explicitTargetId !== userId) {
    const explicitManager = activeFirmUsers.find(
      (candidate) => normalizeId(candidate._id || candidate.id) === explicitTargetId
    );
    if (explicitManager) {
      return [explicitManager];
    }
  }

  if (userRole === 'PRIMARY_ADMIN' || user.isPrimaryAdmin === true) {
    return [];
  }

  const primaryAdmins = activeFirmUsers.filter(
    (candidate) => (normalizeRole(candidate.role) === 'PRIMARY_ADMIN' || candidate.isPrimaryAdmin === true)
      && normalizeId(candidate._id || candidate.id) !== userId
  );

  if (userRole === 'ADMIN') {
    return primaryAdmins;
  }

  const activeAdmins = activeFirmUsers.filter(
    (candidate) => normalizeRole(candidate.role) === 'ADMIN'
      && normalizeId(candidate._id || candidate.id) !== userId
  );

  if (activeAdmins.length > 0) {
    return activeAdmins;
  }

  return primaryAdmins;
};

/**
 * Return all active users in `firmUsers` whose resolved effective manager includes `managerUser`.
 */
const getDirectReportsForManager = (managerUser, firmUsers = []) => {
  const managerId = normalizeId(managerUser?._id || managerUser?.id);
  if (!managerId || !isUserActiveForReporting(managerUser) || !Array.isArray(firmUsers)) {
    return [];
  }

  return firmUsers.filter((candidate) => {
    const candidateId = normalizeId(candidate?._id || candidate?.id);
    if (!candidateId || candidateId === managerId || !isUserActiveForReporting(candidate)) {
      return false;
    }
    const managers = resolveEffectiveManager(candidate, firmUsers);
    return managers.some((resolved) => normalizeId(resolved?._id || resolved?.id) === managerId);
  });
};

module.exports = {
  assertPrimaryAdmin,
  canInviteRole,
  coercePrimaryAdminCreationFields,
  getDirectReportsForManager,
  getTagValidationError,
  isUserActiveForReporting,
  normalizeId,
  resolveEffectiveManager,
};
