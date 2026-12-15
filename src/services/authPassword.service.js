const log = require('../utils/log');
const createAuthPasswordService = (deps) => {
  const {
    normalizeFirmSlug,
    Firm,
    User,
    emailService,
    isActiveStatus,
    FORGOT_PASSWORD_TOKEN_EXPIRY_MINUTES,
    logAuthAudit,
    FORGOT_PASSWORD_OTP_RESEND_COOLDOWN_SECONDS,
    FORGOT_PASSWORD_OTP_EXPIRY_MINUTES,
    FORGOT_PASSWORD_OTP_LOCK_MINUTES,
    authOtpService,
    SALT_ROUNDS,
    DEFAULT_XID,
    DEFAULT_FIRM_ID,
    clearForgotPasswordOtpState,
    generateLoginSessionToken,
    hashLoginSessionToken,
    validatePasswordStrength,
    PASSWORD_POLICY_MESSAGE,
    bcrypt,
    RefreshToken,
    PASSWORD_HISTORY_LIMIT = 5,
    PASSWORD_EXPIRY_DAYS = 60,
    PASSWORD_SETUP_TOKEN_EXPIRY_HOURS = 24,
    isSuperAdminRequest,
    getRequestFirmId,
    resetUserToInvitedState,
    logSecurityAuditEvent,
    SECURITY_AUDIT_ACTIONS,
  } = deps;
  const normalizeIdentifierValue = (value) => {
    if (value == null) return null;
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (typeof value === 'bigint') return value.toString();
    if (typeof value?.toHexString === 'function') return String(value.toHexString());
    if (typeof value === 'object' && value?._id != null) return normalizeIdentifierValue(value._id);
    const serialized = String(value);
    return serialized && serialized !== '[object Object]' ? serialized : null;
  };

  const uniqueTruthy = (values = []) => {
    const seen = new Set();
    return values
      .map((value) => normalizeIdentifierValue(value))
      .filter((value) => {
        if (!value || seen.has(value)) return false;
        seen.add(value);
        return true;
      });
  };

  const buildTenantCandidateIds = (req, firm = null) => uniqueTruthy([
    req?.firmId,
    req?.firm?.id,
    req?.firm?.defaultClientId,
    req?.firm?.legacyFirmId,
    firm?._id,
    firm?.defaultClientId,
    firm?.legacyFirmId,
  ]);

  const resolveForgotPasswordContext = async ({ req, identifier }) => {
    const rawIdentifier = String(identifier || '').trim();
    const isEmailIdentifier = rawIdentifier.includes('@');
    const normalizedEmail = isEmailIdentifier ? rawIdentifier.toLowerCase() : null;
    const normalizedXID = isEmailIdentifier ? null : rawIdentifier.toUpperCase();
    const providedFirmSlug = normalizeFirmSlug(req?.firmSlug || req?.body?.firmSlug || req?.query?.firmSlug || req?.params?.firmSlug);
    let firm = req?.firm || null;

    if (!firm && providedFirmSlug) {
      firm = await Firm.findOne({ firmSlug: providedFirmSlug, status: 'active' }).select('_id name firmSlug defaultClientId legacyFirmId').lean();
      if (!firm?._id) {
        return { user: null, firm: null, ambiguous: false, invalidFirm: true };
      }
    }

    if (firm?._id) {
      const tenantCandidateIds = buildTenantCandidateIds(req, firm);
      const userQuery = {
        ...(isEmailIdentifier ? { email: normalizedEmail } : { xID: normalizedXID }),
        status: 'active',
        isActive: true,
      };
      if (tenantCandidateIds.length > 0) {
        userQuery.$or = [
          { firmId: { $in: tenantCandidateIds } },
          { defaultClientId: { $in: tenantCandidateIds } },
        ];
      }
      const candidates = await User.find(userQuery).limit(2);
      if (candidates.length !== 1) {
        return { user: null, firm, ambiguous: candidates.length > 1, invalidFirm: false };
      }
      const user = candidates[0];
      return { user, firm, ambiguous: false, invalidFirm: false };
    }

    const candidateUsers = await User.find({
      ...(isEmailIdentifier ? { email: normalizedEmail } : { xID: normalizedXID }),
      status: 'active',
      isActive: true,
    }).limit(2);

    if (candidateUsers.length !== 1) {
      return { user: null, firm: null, ambiguous: candidateUsers.length > 1, invalidFirm: false };
    }

    const user = candidateUsers[0];
    const resolvedFirm = await Firm.findById(user.firmId).select('_id name firmSlug').lean();
    if (!resolvedFirm?._id) {
      return { user: null, firm: null, ambiguous: false, invalidFirm: false };
    }
    return { user, firm: resolvedFirm, ambiguous: false, invalidFirm: false };
  };

  const buildForgotPasswordDiagnosticContext = (req, user = null, firm = null) => ({
    requestId: req?.requestId || req?.id || req?.headers?.['x-request-id'] || null,
    firmId: (firm?._id || user?.firmId || null),
    tenantId: (firm?._id || user?.firmId || null),
    userId: user?._id || null,
    userXID: user?.xID || null,
    firmSlug: firm?.firmSlug || req?.firmSlug || null,
  });

  const forgotPassword = async (req, res) => {
    try {
      const { email, firmSlug } = req.body;
      const identifier = String(req.body?.identifier || req.body?.xID || req.body?.xid || email || '').trim();
      const isEmailIdentifier = identifier.includes('@');
      const normalizedEmail = isEmailIdentifier ? identifier.toLowerCase() : null;
      const normalizedXID = isEmailIdentifier ? null : identifier.toUpperCase();

      if (!identifier) {
        return res.status(400).json({
          success: false,
          message: 'Email or xID is required',
        });
      }

      const normalizedFirmSlug = normalizeFirmSlug(firmSlug);
      let resolvedFirmId = req.firmId || null;

      if (!resolvedFirmId && normalizedFirmSlug) {
        const firm = await Firm.findOne({ firmSlug: normalizedFirmSlug }).select('_id firmSlug').lean();
        if (!firm) {
          return res.status(404).json({
            success: false,
            error: 'Firm not found. Please check your firm login URL.',
            message: 'Firm not found. Please check your firm login URL.',
          });
        }
        resolvedFirmId = String(firm._id);
        req.firmId = resolvedFirmId;
        req.firmSlug = firm.firmSlug;
      }

      let user;
      if (resolvedFirmId) {
        user = await User.findOne({
          firmId: resolvedFirmId,
          ...(isEmailIdentifier ? { email: normalizedEmail } : { xID: normalizedXID }),
          status: { $ne: 'deleted' },
        });
      } else {
        const candidateUsers = await User.find({
          ...(isEmailIdentifier ? { email: normalizedEmail } : { xID: normalizedXID }),
          status: { $ne: 'deleted' },
        })
          .limit(2);
        if (candidateUsers.length > 1) {
          log.warn(`[AUTH] Forgot password identifier is ambiguous across firms: ${isEmailIdentifier ? emailService.maskEmail(normalizedEmail) : normalizedXID}`);
          return res.json({
            success: true,
            message: 'If an account exists with this identifier, you will receive a password reset link.',
          });
        }
        user = candidateUsers.length === 1 ? candidateUsers[0] : null;
      }

      if (!user) {
        if (isEmailIdentifier) {
          const emailParts = normalizedEmail.split('@');
          const maskedEmail = emailParts[0].substring(0, 2) + '***@' + (emailParts[1] || '');
          log.info(`[AUTH] Forgot password requested for non-existent email: ${maskedEmail}`);
        } else {
          log.info(`[AUTH] Forgot password requested for non-existent xID: ${normalizedXID}`);
        }

        return res.json({
          success: true,
          message: 'If an account exists with this identifier, you will receive a password reset link.',
        });
      }

      if (!isActiveStatus(user.status)) {
        log.info(`[AUTH] Forgot password requested for inactive user (xID: ${user.xID})`);

        return res.json({
          success: true,
          message: 'If an account exists with this identifier, you will receive a password reset link.',
        });
      }

      const token = emailService.generateSecureToken();
      const tokenHash = emailService.hashToken(token);
      const tokenExpiry = new Date(Date.now() + FORGOT_PASSWORD_TOKEN_EXPIRY_MINUTES * 60 * 1000);

      user.passwordResetTokenHash = tokenHash;
      user.passwordResetExpires = tokenExpiry;
      await user.save();

      try {
        const emailResult = await emailService.sendForgotPasswordEmail(user.email, user.name, token);

        await logAuthAudit({
          xID: user.xID,
          firmId: user.firmId,
          userId: user._id,
          actionType: 'ForgotPasswordRequested',
          description: emailResult.success
            ? `Password reset link sent to ${emailService.maskEmail(user.email)}`
            : `Password reset link failed to send to ${emailService.maskEmail(user.email)}: ${emailResult.error}`,
          performedBy: user.xID,
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
        });
      } catch (emailError) {
        log.error('[AUTH] Failed to send forgot password email:', emailError.message);
      }

      return res.json({
        success: true,
        message: 'If an account exists with this identifier, you will receive a password reset link.',
      });
    } catch (error) {
      log.error('[AUTH] Error in forgot password:', error);
      return res.status(500).json({
        success: false,
        message: 'Error processing password reset request',
      });
    }
  };

  const forgotPasswordInit = async (req, res) => {
    const identifier = String(req.body?.identifier || req.body?.xID || req.body?.xid || req.body?.email || '').trim();
    if (!identifier) {
      return res.status(400).json({ success: false, message: 'email or xID is required' });
    }
    const context = await resolveForgotPasswordContext({ req, identifier });
    if (context.invalidFirm) return res.json({ success: true, message: 'If the account exists, an OTP has been sent to email.' });
    const firm = context.firm;
    const now = Date.now();

    const genericResponse = { success: true, message: 'If the account exists, an OTP has been sent to email.' };
    const user = context.user;
    if (context.ambiguous || !firm?._id) return res.json(genericResponse);
    if (!user) return res.json(genericResponse);

    const lastSentAtMs = user.forgotPasswordOtpLastSentAt ? new Date(user.forgotPasswordOtpLastSentAt).getTime() : 0;
    const resendCooldownEndsAt = lastSentAtMs + (FORGOT_PASSWORD_OTP_RESEND_COOLDOWN_SECONDS * 1000);
    if (now < resendCooldownEndsAt) {
      return res.status(429).json({
        success: false,
        message: 'Too many attempts',
        retryAfter: Math.ceil((resendCooldownEndsAt - now) / 1000),
      });
    }

    const diagnostics = buildForgotPasswordDiagnosticContext(req, user, firm);
    const otp = authOtpService.generateOtp();
    user.forgotPasswordOtpHash = await authOtpService.hashOtp(otp, SALT_ROUNDS);
    user.forgotPasswordOtpExpiresAt = new Date(Date.now() + FORGOT_PASSWORD_OTP_EXPIRY_MINUTES * 60 * 1000);
    user.forgotPasswordOtpAttempts = 0;
    user.forgotPasswordOtpLastSentAt = new Date();
    user.forgotPasswordOtpLockedUntil = null;
    user.forgotPasswordOtpResendCount = Number(user.forgotPasswordOtpResendCount || 0) + 1;
    user.forgotPasswordResetTokenHash = null;
    user.forgotPasswordResetTokenExpiresAt = null;
    await user.save();
    log.info('FORGOT_PASSWORD_OTP_SEND_ATTEMPTED', diagnostics);
    try {
      await emailService.sendForgotPasswordOtpEmail({
        email: user.email,
        name: user.name,
        otp,
        firmName: firm.name,
        firmSlug: firm.firmSlug,
        expiryMinutes: FORGOT_PASSWORD_OTP_EXPIRY_MINUTES,
      });
      log.info('FORGOT_PASSWORD_OTP_SEND_SUCCEEDED', diagnostics);
    } catch (error) {
      log.error('FORGOT_PASSWORD_OTP_SEND_FAILED', {
        ...diagnostics,
        checkpoint: 'email_service_send',
        error: error?.message || 'UNKNOWN_ERROR',
      });
    }
    await logAuthAudit({
      xID: user.xID || DEFAULT_XID,
      firmId: user.firmId || DEFAULT_FIRM_ID,
      userId: user._id,
      actionType: 'FORGOT_PASSWORD_OTP_SENT',
      description: 'Forgot-password OTP issued',
      performedBy: user.xID || DEFAULT_XID,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
      metadata: {
        eventType: 'FORGOT_PASSWORD_OTP_SENT',
        firmSlug: req.firmSlug || null,
      },
    }, req);

    return res.json({
      ...genericResponse,
      resendCooldownSeconds: FORGOT_PASSWORD_OTP_RESEND_COOLDOWN_SECONDS,
      firmSlug: firm.firmSlug || null,
    });
  };

  const forgotPasswordVerify = async (req, res) => {
    try {
      const identifier = String(req.body?.identifier || req.body?.xID || req.body?.xid || req.body?.email || '').trim();
      const otp = String(req.body?.otp || '').trim();
      if (!identifier || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({ success: false, message: 'email/xID and valid OTP are required' });
      }
      const context = await resolveForgotPasswordContext({ req, identifier });
      if (context.invalidFirm) {
        return res.status(401).json({ success: false, message: 'Invalid or expired OTP' });
      }
      const firm = context.firm;
      const user = context.user;
      const diagnostics = buildForgotPasswordDiagnosticContext(req, user, firm);
      log.info('FORGOT_PASSWORD_VERIFY_ATTEMPTED', diagnostics);
      if (!user || !user.forgotPasswordOtpHash || !user.forgotPasswordOtpExpiresAt || user.forgotPasswordOtpExpiresAt.getTime() < Date.now()) {
        log.warn('FORGOT_PASSWORD_VERIFY_FAILED', { ...diagnostics, checkpoint: 'otp_missing_or_expired' });
        return res.status(401).json({ success: false, message: 'Invalid or expired OTP' });
      }

      const activeLockSeconds = user.forgotPasswordOtpLockedUntil
      ? Math.max(0, Math.ceil((new Date(user.forgotPasswordOtpLockedUntil).getTime() - Date.now()) / 1000))
      : 0;
      if (activeLockSeconds > 0) {
        log.warn('FORGOT_PASSWORD_VERIFY_FAILED', { ...diagnostics, checkpoint: 'otp_lock_active' });
        return res.status(429).json({ success: false, message: 'Too many attempts', retryAfter: activeLockSeconds });
      }

      const attempts = Number(user.forgotPasswordOtpAttempts || 0);
      if (attempts >= 5) {
      user.forgotPasswordOtpLockedUntil = new Date(Date.now() + (FORGOT_PASSWORD_OTP_LOCK_MINUTES * 60 * 1000));
      await user.save();
      log.warn('FORGOT_PASSWORD_VERIFY_FAILED', { ...diagnostics, checkpoint: 'otp_max_attempts' });
      return res.status(429).json({ success: false, message: 'Too many attempts' });
      }

      const ok = await authOtpService.verifyOtp(otp, user.forgotPasswordOtpHash);
      if (!ok) {
      const attemptState = authOtpService.incrementAttempts(attempts, 5);
      user.forgotPasswordOtpAttempts = attemptState.attempts;
      if (attemptState.exhausted) {
        user.forgotPasswordOtpLockedUntil = new Date(Date.now() + (FORGOT_PASSWORD_OTP_LOCK_MINUTES * 60 * 1000));
      }
      await user.save();
      await logAuthAudit({
        xID: user.xID || DEFAULT_XID,
        firmId: user.firmId || DEFAULT_FIRM_ID,
        userId: user._id,
        actionType: 'FORGOT_PASSWORD_OTP_FAILED',
        description: 'Forgot-password OTP verification failed',
        performedBy: user.xID || DEFAULT_XID,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        metadata: {
          eventType: 'FORGOT_PASSWORD_OTP_FAILED',
          attempts: user.forgotPasswordOtpAttempts,
        },
      }, req);
        log.warn('FORGOT_PASSWORD_VERIFY_FAILED', { ...diagnostics, checkpoint: attemptState.exhausted ? 'otp_attempts_exhausted' : 'otp_invalid' });
        return res.status(attemptState.exhausted ? 429 : 401).json({
        success: false,
        message: attemptState.exhausted ? 'Too many attempts' : 'Invalid or expired OTP',
      });
      }

      clearForgotPasswordOtpState(user);
      const resetToken = generateLoginSessionToken();
      user.forgotPasswordResetTokenHash = hashLoginSessionToken(resetToken);
      user.forgotPasswordResetTokenExpiresAt = new Date(Date.now() + FORGOT_PASSWORD_OTP_EXPIRY_MINUTES * 60 * 1000);
      await user.save();
    await logAuthAudit({
      xID: user.xID || DEFAULT_XID,
      firmId: user.firmId || DEFAULT_FIRM_ID,
      userId: user._id,
      actionType: 'FORGOT_PASSWORD_OTP_VERIFIED',
      description: 'Forgot-password OTP verified',
      performedBy: user.xID || DEFAULT_XID,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
      metadata: {
        eventType: 'FORGOT_PASSWORD_OTP_VERIFIED',
      },
    }, req);
      return res.json({ success: true, message: 'OTP verified', resetToken, firmSlug: firm?.firmSlug || null });
    } catch (error) {
      log.error('FORGOT_PASSWORD_VERIFY_FAILED', {
        requestId: req?.requestId || req?.id || req?.headers?.['x-request-id'] || null,
        checkpoint: 'unexpected_error',
        error: error?.message || 'UNKNOWN_ERROR',
      });
      return res.status(401).json({ success: false, message: 'Invalid or expired OTP' });
    }
  };

  const forgotPasswordResetWithOtp = async (req, res) => {
    const identifier = String(req.body?.identifier || req.body?.xID || req.body?.xid || req.body?.email || '').trim();
    const resetToken = String(req.body?.resetToken || '').trim();
    const password = String(req.body?.password || '');
    if (!identifier || !resetToken || !password) {
      return res.status(400).json({ success: false, message: 'email/xID, resetToken, and password are required' });
    }

    if (!validatePasswordStrength(password)) {
      return res.status(400).json({ success: false, message: PASSWORD_POLICY_MESSAGE });
    }

    const context = await resolveForgotPasswordContext({ req, identifier });
    if (context.invalidFirm) {
      return res.status(401).json({ success: false, message: 'Invalid or expired reset session' });
    }
    const firm = context.firm;
    const user = context.user;
    if (!user || !user.forgotPasswordResetTokenHash || !user.forgotPasswordResetTokenExpiresAt || user.forgotPasswordResetTokenExpiresAt.getTime() < Date.now()) {
      return res.status(401).json({ success: false, message: 'Invalid or expired reset session' });
    }
    if (!resetToken || hashLoginSessionToken(resetToken) !== user.forgotPasswordResetTokenHash) {
      return res.status(401).json({ success: false, message: 'Invalid or expired reset session' });
    }

    user.passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    user.passwordSet = true;
    user.passwordSetAt = new Date();
    user.forcePasswordReset = false;
    clearForgotPasswordOtpState(user);
    user.forgotPasswordResetTokenHash = null;
    user.forgotPasswordResetTokenExpiresAt = null;
    await user.save();
    await logAuthAudit({
      xID: user.xID || DEFAULT_XID,
      firmId: user.firmId || DEFAULT_FIRM_ID,
      userId: user._id,
      actionType: 'FORGOT_PASSWORD_RESET_SUCCESS',
      description: 'Password reset completed via OTP flow',
      performedBy: user.xID || DEFAULT_XID,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    }, req);

    return res.json({ success: true, message: 'Password reset successful', firmSlug: firm?.firmSlug || null });
  };

  const changePassword = async (req, res) => {
    try {
      const { currentPassword, newPassword } = req.body;

      if (!currentPassword || !newPassword) {
        return res.status(400).json({
          success: false,
          message: 'currentPassword and newPassword are required',
        });
      }
      if (!validatePasswordStrength(newPassword)) {
        return res.status(400).json({
          success: false,
          message: PASSWORD_POLICY_MESSAGE,
        });
      }

      const user = req.user;
      if (user.mustSetPassword) {
        return res.status(403).json({
          success: false,
          code: 'PASSWORD_SETUP_REQUIRED',
          mustSetPassword: true,
          redirectPath: '/auth/setup-account',
        });
      }

      const isValidPassword = await bcrypt.compare(currentPassword, user.passwordHash);
      if (!isValidPassword) {
        return res.status(401).json({
          success: false,
          message: 'Current password is incorrect',
        });
      }

      const passwordHistory = user.passwordHistory || [];
      const passwordHistorySlice = passwordHistory.slice(-PASSWORD_HISTORY_LIMIT);
      const passwordHistoryResults = await Promise.all(
        passwordHistorySlice.map((oldPassword) => bcrypt.compare(newPassword, oldPassword.hash))
      );

      if (passwordHistoryResults.includes(true)) {
        return res.status(400).json({
          success: false,
          message: 'Cannot reuse any of your last 5 passwords',
        });
      }

      const isSameAsCurrent = await bcrypt.compare(newPassword, user.passwordHash);
      if (isSameAsCurrent) {
        return res.status(400).json({
          success: false,
          message: 'New password must be different from current password',
        });
      }

      const newPasswordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
      user.passwordHistory.push({
        hash: user.passwordHash,
        changedAt: new Date(),
      });
      if (user.passwordHistory.length > PASSWORD_HISTORY_LIMIT) {
        user.passwordHistory = user.passwordHistory.slice(-PASSWORD_HISTORY_LIMIT);
      }

      user.passwordHash = newPasswordHash;
      user.passwordLastChangedAt = new Date();
      user.passwordExpiresAt = new Date(Date.now() + PASSWORD_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
      user.mustChangePassword = false;
      user.mustSetPassword = false;
      user.passwordSetAt = new Date();

      await user.save();

      await RefreshToken.updateMany(
        { userId: user._id, isRevoked: false },
        { isRevoked: true }
      );

      await logAuthAudit({
        xID: user.xID,
        firmId: user.firmId,
        userId: user._id,
        actionType: 'PasswordChanged',
        description: 'User changed their password',
        performedBy: user.xID,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });
      await logSecurityAuditEvent({
        req,
        action: SECURITY_AUDIT_ACTIONS.PASSWORD_CHANGE,
        resource: 'auth/change-password',
        userId: user._id,
        firmId: user.firmId,
        xID: user.xID,
        performedBy: user.xID,
        description: 'User changed their password',
      }).catch(() => null);

      return res.json({
        success: true,
        message: 'Password changed successfully',
      });
    } catch (error) {
      log.error('[AUTH] Change password error:', error);
      return res.status(500).json({
        success: false,
        message: 'Error changing password',
      });
    }
  };

  const resetPassword = async (req, res) => {
    try {
      const { xID } = req.body;
      if (!xID) {
        return res.status(400).json({
          success: false,
          message: 'xID is required',
        });
      }

      const admin = req.user;
      const lookupQuery = { xID: xID.toUpperCase() };
      if (!isSuperAdminRequest(req)) {
        lookupQuery.firmId = getRequestFirmId(req);
      }
      const user = await User.findOne(lookupQuery);
      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      const token = emailService.generateSecureToken();
      const tokenHash = emailService.hashToken(token);
      const tokenExpiry = new Date(Date.now() + PASSWORD_SETUP_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);

      user.passwordHash = null;
      user.passwordSet = false;
      resetUserToInvitedState(user, {
        tokenHash,
        tokenExpiry,
        inviteSentAt: new Date(),
      });
      user.passwordExpiresAt = null;
      user.failedLoginAttempts = 0;
      user.lockUntil = null;
      user.passwordSetAt = null;

      await user.save();

      let firmSlug = null;
      let firmName = null;
      if (user.firmId) {
        const firm = await Firm.findById(user.firmId);
        if (firm) {
          firmSlug = firm.firmSlug;
          firmName = firm.name;
        }
      }

      try {
        const emailResult = await emailService.sendPasswordSetupEmail({
          email: user.email,
          name: user.name,
          token,
          xID: user.xID,
          firmSlug,
          role: user.role,
          firmName: firmName || undefined,
          invitedBy: admin.name || admin.xID,
          req,
        });

        if (!emailResult.success) {
          throw new Error(emailResult.error || 'Email provider did not confirm delivery');
        }

        await logAuthAudit({
          xID: user.xID,
          firmId: user.firmId,
          userId: user._id,
          actionType: 'PasswordSetupEmailSent',
          description: `Password reset email sent to ${emailService.maskEmail(user.email)}`,
          performedBy: admin.xID,
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
        });
      } catch (emailError) {
        log.warn('[AUTH] Failed to send password setup email:', emailError.message);
        await logAuthAudit({
          xID: user.xID,
          firmId: user.firmId,
          userId: user._id,
          actionType: 'PasswordSetupEmailFailed',
          description: `Password reset email failed to send to ${emailService.maskEmail(user.email)}: ${emailError.message}`,
          performedBy: admin.xID,
          ipAddress: req.ip,
          userAgent: req.get('user-agent'),
        });
        return res.status(500).json({
          success: false,
          message: 'Failed to send password reset link. Please check email service configuration.',
        });
      }

      await logAuthAudit({
        xID: user.xID,
        firmId: user.firmId,
        userId: user._id,
        actionType: 'PasswordResetByAdmin',
        description: 'Password reset by admin - setup email sent',
        performedBy: admin.xID,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        metadata: { resetBy: admin.xID },
      });

      return res.json({
        success: true,
        message: 'Password reset successfully. User will receive an email with setup instructions.',
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Error resetting password',
      });
    }
  };

  return {
    changePassword,
    resetPassword,
    forgotPassword,
    forgotPasswordInit,
    forgotPasswordVerify,
    forgotPasswordResetWithOtp,
  };
};

module.exports = createAuthPasswordService;
