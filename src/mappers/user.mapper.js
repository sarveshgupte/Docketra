const { normalizeRole } = require('../utils/role.utils');

const derivePasswordConfigured = (user) => {
  const passwordHash = user?.passwordHash || user?.authProviders?.local?.passwordHash || null;
  return Boolean(passwordHash) && user?.mustSetPassword === false;
};

const mapUserResponse = (user) => {
  if (!user) return null;

  const resolvedFirmId = user?.firmId?._id?.toString?.() || user?.firmId?.toString?.() || user?.firmId || null;

  return {
    _id: user._id,
    id: user._id?.toString?.() || user.id || null,
    xID: user.xID,
    name: user.name,
    email: user.email,
    role: normalizeRole(user.role),
    legacyRole: user.role,
    status: user.status,
    isActive: user.isActive,
    isSystem: Boolean(user.isSystem),
    isPrimaryAdmin: Boolean(user.isPrimaryAdmin),
    lockUntil: user.lockUntil ?? null,
    lockedByAdmin: Boolean(user.lockedByAdmin),
    mustSetPassword: Boolean(user.mustSetPassword),
    passwordSet: Boolean(user.passwordSet),
    passwordSetAt: user.passwordSetAt ?? null,
    passwordConfigured: derivePasswordConfigured(user),
    allowedCategories: Array.isArray(user.allowedCategories) ? user.allowedCategories : [],
    restrictedClientIds: Array.isArray(user.restrictedClientIds) ? user.restrictedClientIds : [],
    clientAccess: Array.isArray(user.clientAccess) ? user.clientAccess : [],
    primaryAdminId: user.primaryAdminId ?? null,
    adminId: user.adminId ?? null,
    managerId: user.managerId ?? null,
    reportsTo: user.reportsTo ?? user.reportsToUserId ?? user.managerId ?? null,
    teamId: user.teamId ?? null,
    teamIds: Array.isArray(user.teamIds) ? user.teamIds : (user.teamId ? [user.teamId] : []),
    defaultClientId: user.defaultClientId ?? null,
    firmId: resolvedFirmId,
    firm: user?.firmId && typeof user.firmId === 'object'
      ? {
          id: user.firmId._id?.toString?.() || resolvedFirmId,
          firmId: user.firmId.firmId || null,
          name: user.firmId.name || null,
        }
      : null,
    createdAt: user.createdAt ?? null,
    updatedAt: user.updatedAt ?? null,
  };
};

module.exports = {
  derivePasswordConfigured,
  mapUserResponse,
};
