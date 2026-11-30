const bcrypt = require('bcrypt');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Firm = require('../models/Firm.model');
const Client = require('../models/Client.model');
const User = require('../models/User.model');
const SignupSession = require('../models/SignupSession.model');
const { generateNextXID } = require('./xIDGenerator');
const { ensureTenantKey } = require('../security/encryption.service');
const { generateNextClientId } = require('./clientIdGenerator');
const { slugify } = require('../utils/slugify');
const { escapeRegExp } = require('../utils/regexp.utils');
const emailService = require('./email.service');
const jwtService = require('./jwt.service');
const config = require('../config/config');
const { acquireLock, releaseLock } = require('./redisLock.service');
const { safeAuditLog, safeQueueEmail } = require('./safeSideEffects.service');
const log = require('../utils/log');
const {
  consumeSignupQuota,
  consumeOtpAttempt,
  consumeOtpResendQuota,
  clearOtpAttempts,
} = require('./signupRateLimit.service');
const { coercePrimaryAdminCreationFields } = require('../utils/hierarchy.utils');
const { setupDefaultFirm } = require('./firmSetup.service');
const { resolveCanonicalTenantFromFirmId } = require('./tenantIdentity.service');
const { RESERVED_FIRM_SLUGS } = require('../middleware/firmSlugGuard.middleware');
const { PIONEER_COHORT_CONFIG } = require('../constants/subscriptionPlans');
const { resolveAllowedFrontendOrigin } = require('./authGoogle.service');

const SALT_ROUNDS = 10;
const OTP_EXPIRY_MINUTES = 5;
const MAX_OTP_ATTEMPTS = 5;
const OTP_BLOCK_MINUTES = Math.max(1, Math.ceil(config.security.rateLimit.otpVerifyBlockSeconds / 60));
const MAX_RESEND_COUNT = config.security.rateLimit.signupOtpMaxResends;
const MAX_SLUG_COLLISION_RETRIES = 5;
const OTP_RESEND_COOLDOWN = config.security.rateLimit.otpResendCooldownSeconds;
const PHONE_REGEX = /^[0-9]{10}$/;
const EMAIL_ENUMERATION_SAFE_MESSAGE = 'If the details are valid, a verification code will be sent shortly.';
const GENERIC_VERIFICATION_FAILURE_MESSAGE = 'Verification failed';
const MIN_PUBLIC_RESPONSE_MS = 350;
const DUMMY_BCRYPT_HASH = '$2b$10$7EqJtq98hPqEX7fNZaFWoOhi8sB0QYfJOLLm1Aun1vDLteA94ppI.';
const OTP_RATE_LIMIT_MESSAGE = 'Too many OTP attempts. Try again later.';
const RESERVED_FIRM_SLUG_SET = new Set(RESERVED_FIRM_SLUGS);

const logSignupAuthEvent = async ({
  eventType,
  email,
  req = null,
  userId = null,
  firmId = null,
  metadata = null,
}) => {
  try {
    const normalizedEmail = email ? email.toLowerCase().trim() : null;
    await safeAuditLog({
      eventType,
      xID: normalizedEmail || 'UNKNOWN',
      firmId: firmId ? String(firmId) : 'PLATFORM',
      userId: userId || null,
      description: `Auth event: ${eventType}`,
      performedBy: normalizedEmail || 'SYSTEM',
      req,
      metadata: {
        eventType,
        email: normalizedEmail,
        userId: userId ? String(userId) : null,
        firmId: firmId ? String(firmId) : null,
        ipAddress: req?.ip || null,
        timestamp: new Date().toISOString(),
        ...metadata,
      },
    });
  } catch (error) {
    log.error(`[PUBLIC_SIGNUP][AUDIT] Failed to record ${eventType}:`, error.message);
  }
};

const resolveOtpExpiry = (record) => record.otpExpiresAt;
const resolveOtpLastSentAt = (record) => record.otpLastSentAt;
const resolveOtpResendCount = (record) => record.otpResendCount ?? 0;
const resolveConsumedAt = (record) => record.consumedAt || record.consumed_at;
const normalizePhone = (phone) => (typeof phone === 'string' ? phone.trim() : '');

const enforceMinimumDuration = async (startedAt, minimumMs = MIN_PUBLIC_RESPONSE_MS) => {
  const elapsed = Date.now() - startedAt;
  if (elapsed < minimumMs) {
    await new Promise((resolve) => setTimeout(resolve, minimumMs - elapsed));
  }
};

/**
 * Generate a 6-digit numeric OTP using crypto.randomInt (CSPRNG-backed in Node crypto).
 * @returns {string} 6-digit OTP string
 */
const generateOtp = () => {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
};

/**
 * Check if email already belongs to an admin system user (firm owner)
 * @param {string} email
 * @returns {Promise<boolean>}
 */
const isEmailFirmOwner = async (email) => {
  const existing = await User.findOne({
    email: email.toLowerCase().trim(),
    isSystem: true,
    role: 'PRIMARY_ADMIN',
    status: { $ne: 'deleted' },
  }).lean();
  return !!existing;
};

const findExistingSignupUser = async ({ email, phone, session = null }) => {
  const userQuery = User.findOne({
    status: { $ne: 'deleted' },
    $or: [
      { email: email.toLowerCase().trim() },
      { phoneNumber: normalizePhone(phone) },
    ],
  });

  if (session) {
    userQuery.session(session);
  }

  return userQuery.lean();
};

/**
 * Initiate a manual signup flow
 * @param {Object} params - { name, email, password, phone }
 * @returns {Promise<Object>} result
 */
const initiateSignup = async ({
  name,
  email,
  password,
  phone,
  firmName,
  legalConsent = null,
  session = null,
  req = null,
}) => {
  const startedAt = Date.now();
  const normalizedEmail = email.toLowerCase().trim();
  const normalizedPhone = normalizePhone(phone);
  const quota = await consumeSignupQuota({ email: normalizedEmail, ip: req?.ip });
  if (!quota.allowed) {
    return { success: false, status: 429, message: 'Too many requests. Please try again later.' };
  }

  if (!PHONE_REGEX.test(normalizedPhone)) {
    return { success: false, status: 400, message: 'Phone number must be 10 digits' };
  }

  const existingUser = await findExistingSignupUser({
    email: normalizedEmail,
    phone: normalizedPhone,
    session,
  });

  await SignupSession.deleteMany({
    $or: [
      { otpExpiresAt: { $lt: new Date() } },
    ],
  }, { session });

  // Remove any existing temporary signup for this email
  await SignupSession.deleteMany({ email: normalizedEmail }, { session });

  if (existingUser) {
    log.warn('SIGNUP_FAILED', { req, email: normalizedEmail, reason: 'EMAIL_OR_PHONE_IN_USE' });
    await enforceMinimumDuration(startedAt);
    return { success: false, status: 409, message: 'Email or phone number already registered' };
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const otp = generateOtp();
  const otpHash = await bcrypt.hash(otp, SALT_ROUNDS);

  const otpExpiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);
  await SignupSession.create([{
    name: name.trim(),
    email: normalizedEmail,
    firmName: firmName.trim(),
    passwordHash,
    phone: normalizedPhone,
    provider: 'manual',
    otpHash,
    otpExpiresAt,
    otpAttempts: 0,
    attemptCount: 0,
    otpBlockedUntil: null,
    otpResendCount: 0,
    otpLastSentAt: new Date(),
    isVerified: false,
    consumedAt: null,
    legalConsent: legalConsent || null,
  }], session ? { session } : undefined);

  // OTP delivery is auth-critical: fail fast when email cannot be dispatched.
  const initialOtpResult = await emailService.sendSignupOtpEmail({
    email: normalizedEmail,
    name: name.trim(),
    otp,
    expiryMinutes: OTP_EXPIRY_MINUTES,
  });
  if (!initialOtpResult?.success) {
    throw new Error(initialOtpResult?.error || 'SIGNUP_OTP_SEND_FAILED');
  }

  await logSignupAuthEvent({ eventType: 'SIGNUP_INITIATED', email: normalizedEmail, req });
  await logSignupAuthEvent({ eventType: 'OTP_SENT', email: normalizedEmail, req });
  log.info('OTP_SENT', { req, email: normalizedEmail, event: 'OTP_SENT' });
  await enforceMinimumDuration(startedAt);

  return { success: true, message: EMAIL_ENUMERATION_SAFE_MESSAGE };
};

/**
 * Verify OTP for a temporary signup
 * @param {Object} params - { email, otp }
 * @returns {Promise<Object>} result
 */
const verifyOtp = async ({ email, otp, session = null, req = null }) => {
  if (!session) {
    throw new Error('Transaction session is required');
  }

  const startedAt = Date.now();
  const normalizedEmail = email.toLowerCase().trim();
  let otpAttempt;
  try {
    otpAttempt = await consumeOtpAttempt({ email: normalizedEmail, ip: req?.ip });
  } catch (error) {
    if (error.message === OTP_RATE_LIMIT_MESSAGE) {
      return { success: false, status: 429, message: OTP_RATE_LIMIT_MESSAGE };
    }
    throw error;
  }
  if (!otpAttempt.allowed) {
    return { success: false, status: 429, message: OTP_RATE_LIMIT_MESSAGE };
  }

  const lock = await acquireLock({ key: `tenant_bootstrap_lock:${normalizedEmail}`, ttlSeconds: 30 });
  if (!lock.acquired) {
    return { success: false, status: 409, message: 'Signup already in progress' };
  }

  try {
    const record = await SignupSession.findOne({ email: normalizedEmail, provider: 'manual' }).session(session);
    if (!record) {
      await enforceMinimumDuration(startedAt);
      return { success: false, status: 400, message: GENERIC_VERIFICATION_FAILURE_MESSAGE };
    }

    if (resolveConsumedAt(record)) {
      await enforceMinimumDuration(startedAt);
      return { success: false, status: 400, message: GENERIC_VERIFICATION_FAILURE_MESSAGE };
    }

    const otpExpiry = resolveOtpExpiry(record);
    if (!otpExpiry || otpExpiry.getTime() < Date.now()) {
      await enforceMinimumDuration(startedAt);
      return { success: false, status: 400, message: GENERIC_VERIFICATION_FAILURE_MESSAGE };
    }

    const currentAttemptCount = (record.attemptCount ?? record.attempt_count ?? record.otpAttempts ?? 0);
    if (currentAttemptCount >= MAX_OTP_ATTEMPTS) {
      await enforceMinimumDuration(startedAt);
      return { success: false, status: 429, message: OTP_RATE_LIMIT_MESSAGE };
    }

    const nextAttemptCount = currentAttemptCount + 1;
    // Canonical counter is attemptCount (attempt_count alias). otpAttempts is retained for backward compatibility.
    record.otpAttempts = nextAttemptCount;
    record.attemptCount = nextAttemptCount;

    const existingUser = await User.findOne({ email: normalizedEmail, status: { $ne: 'deleted' } }).session(session);
    if (existingUser) {
      await enforceMinimumDuration(startedAt);
      return { success: false, status: 409, message: 'Account already exists' };
    }

    const otpHashToCompare = record.otpHash || DUMMY_BCRYPT_HASH;
    const isValid = await bcrypt.compare(otp, otpHashToCompare);
    if (!record.otpHash || !isValid) {
      if (record.otpAttempts >= MAX_OTP_ATTEMPTS) {
        record.otpBlockedUntil = new Date(Date.now() + OTP_BLOCK_MINUTES * 60 * 1000);
      }
      await record.save({ session });
      log.warn('SIGNUP_FAILED', { req, email: normalizedEmail, reason: 'INVALID_OTP' });
      await enforceMinimumDuration(startedAt);
      return { success: false, status: 400, message: GENERIC_VERIFICATION_FAILURE_MESSAGE };
    }

    const tenant = await createTenant({
      name: record.name,
      email: normalizedEmail,
      firmName: record.firmName,
      passwordHash: record.passwordHash || null,
      phone: record.phone || null,
      legalConsent: record.legalConsent || null,
      session,
      req,
    });

    await SignupSession.deleteOne({ _id: record._id }, { session });

    // Welcome credentials are onboarding-critical; send immediately so users
    // receive login details right after successful OTP verification.
    const welcomeEmailResult = await sendSignupWelcomeEmail({
      name: record.name,
      email: normalizedEmail,
      xid: tenant.xid,
      firmName: record.firmName,
      firmSlug: tenant.firmSlug,
      req,
    });

    await clearOtpAttempts({ email: normalizedEmail, ip: req?.ip });
    await logSignupAuthEvent({ eventType: 'OTP_VERIFIED', email: normalizedEmail, req, userId: tenant.userId, firmId: tenant.firmId });
    await logSignupAuthEvent({
      eventType: 'SIGNUP_COMPLETED',
      email: normalizedEmail,
      req,
      userId: tenant.userId,
      firmId: tenant.firmId,
      metadata: { firmSlug: tenant.firmSlug },
    });
    log.info('OTP_VERIFIED', { req, email: normalizedEmail, firmSlug: tenant.firmSlug });
    log.info('SIGNUP_COMPLETED', { req, email: normalizedEmail, firmSlug: tenant.firmSlug, xid: tenant.xid });
    const token = jwtService.generateAccessToken({
      userId: String(tenant.userId),
      role: 'PRIMARY_ADMIN',
      firmId: String(tenant.firmId),
      firmSlug: tenant.firmSlug,
      defaultClientId: String(tenant.defaultClientId),
      isSuperAdmin: false,
    });

    await enforceMinimumDuration(startedAt);
    return {
      success: true,
      message: 'Signup successful',
      token,
      userId: tenant.userId,
      xid: tenant.xid,
      firmSlug: tenant.firmSlug,
      firmUrl: tenant.firmUrl,
      redirectPath: `/app/firm/${tenant.firmSlug}/setup`,
      welcomeEmailSent: Boolean(welcomeEmailResult?.success),
      welcomeEmailError: welcomeEmailResult?.success ? null : (welcomeEmailResult?.error || null),
    };
  } catch (error) {
    log.error('SIGNUP_FAILED', { req, email: normalizedEmail, reason: 'VERIFY_OTP_ERROR', error: error.message });
    await enforceMinimumDuration(startedAt);
    throw error;
  } finally {
    await releaseLock(lock);
  }
};

/**
 * Resend OTP for a temporary signup
 * @param {Object} params - { email }
 * @returns {Promise<Object>} result
 */
const resendOtp = async ({ email, req = null }) => {
  const startedAt = Date.now();
  const normalizedEmail = email.toLowerCase().trim();
  const resendQuota = await consumeOtpResendQuota({ email: normalizedEmail, ip: req?.ip });
  if (!resendQuota.allowed) {
    return { success: false, status: 429, message: 'Too many OTP resend requests. Please try again later.' };
  }
  const record = await SignupSession.findOne({ email: normalizedEmail, provider: 'manual' });

  if (!record) {
    await enforceMinimumDuration(startedAt);
    return { success: true, message: EMAIL_ENUMERATION_SAFE_MESSAGE };
  }

  const resendCount = resolveOtpResendCount(record);
  if (resendCount >= MAX_RESEND_COUNT) {
    await enforceMinimumDuration(startedAt);
    return { success: true, message: EMAIL_ENUMERATION_SAFE_MESSAGE };
  }

  const lastOtpSentAt = resolveOtpLastSentAt(record);
  if (lastOtpSentAt) {
    const secondsSinceLastOtp = (Date.now() - lastOtpSentAt.getTime()) / 1000;
    if (secondsSinceLastOtp < OTP_RESEND_COOLDOWN) {
      await enforceMinimumDuration(startedAt);
      return { success: true, message: EMAIL_ENUMERATION_SAFE_MESSAGE };
    }
  }

  const otp = generateOtp();
  const otpHash = await bcrypt.hash(otp, SALT_ROUNDS);
  const otpExpiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

  record.otpHash = otpHash;
  record.otpExpiresAt = otpExpiresAt;
  record.otpAttempts = 0;
  record.attemptCount = 0;
  record.otpBlockedUntil = null;
  record.otpResendCount = resendCount + 1;
  record.otpLastSentAt = new Date();
  record.consumedAt = null;
  await record.save();

  // OTP delivery is auth-critical: fail fast when email cannot be dispatched.
  const resendOtpResult = await emailService.sendSignupOtpEmail({
    email: normalizedEmail,
    name: record.name,
    otp,
    expiryMinutes: OTP_EXPIRY_MINUTES,
    isResend: true,
  });
  if (!resendOtpResult?.success) {
    throw new Error(resendOtpResult?.error || 'SIGNUP_OTP_RESEND_FAILED');
  }

  await logSignupAuthEvent({ eventType: 'OTP_SENT', email: normalizedEmail, req, metadata: { resend: true } });
  log.info('OTP_SENT', { req, email: normalizedEmail, event: 'OTP_RESENT' });
  await enforceMinimumDuration(startedAt);

  return { success: true, message: EMAIL_ENUMERATION_SAFE_MESSAGE };
};

const generateUniqueSlug = async (firmName, session, retryOffset = 0) => {
  let firmSlug = slugify(firmName.trim());
  if (RESERVED_FIRM_SLUG_SET.has(firmSlug)) {
    firmSlug = `${firmSlug}-workspace`;
  }
  const originalSlug = firmSlug;
  const existingSlugs = await Firm.find({
    firmSlug: { $regex: new RegExp(`^${escapeRegExp(originalSlug)}(?:-\\d+)?$`) },
  }).session(session).select('firmSlug');

  if (existingSlugs.length > 0 || retryOffset > 0) {
    const maxSuffix = existingSlugs.reduce((max, doc) => {
      const match = doc.firmSlug.match(/-(\d+)$/);
      const suffixNumber = match ? parseInt(match[1], 10) : 0;
      return Math.max(max, suffixNumber);
    }, 0);
    firmSlug = `${originalSlug}-${maxSuffix + retryOffset + 1}`;
  }
  return firmSlug;
};

/**
 * Generate the next firmId (FIRM001, FIRM002, etc.)
 * @param {object} session - MongoDB session
 * @returns {Promise<string>} firmId
 */
const generateFirmId = async (session) => {
  const lastFirm = await Firm.findOne({}, {}, { session }).sort({ createdAt: -1 });
  let firmNumber = 1;
  if (lastFirm && lastFirm.firmId) {
    const match = lastFirm.firmId.match(/FIRM(\d+)/);
    if (match) {
      firmNumber = parseInt(match[1], 10) + 1;
    }
  }
  return `FIRM${firmNumber.toString().padStart(3, '0')}`;
};

/**
 * Build firm URL based on available configuration
 * @param {string} firmSlug
 * @returns {string} firmUrl
 */
const buildFirmUrl = (firmSlug, req = null, preferredOrigin = null) => {
  const appRootDomain = String(process.env.APP_ROOT_DOMAIN || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (appRootDomain) {
    return `https://${firmSlug}.${appRootDomain}/login`;
  }

  const requestOrigin = resolveAllowedFrontendOrigin(
    preferredOrigin || req?.headers?.origin || req?.headers?.referer || req?.query?.returnTo
  );
  const defaultOrigin = process.env.NODE_ENV === 'production' ? 'https://docketshq.com' : 'http://localhost:3000';
  const frontendUrl = requestOrigin || String(process.env.FRONTEND_URL || defaultOrigin).trim();

  try {
    const resolved = new URL(frontendUrl);
    return `${resolved.origin}/${firmSlug}/login`;
  } catch (_error) {
    const normalizedFrontendUrl = frontendUrl.replace(/\/+$/, '');
    return `${normalizedFrontendUrl}/${firmSlug}/login`;
  }
};

const sendSignupWelcomeEmail = async ({
  name,
  email,
  firmName,
  xid,
  firmSlug,
  authProvider = 'password',
  req = null,
  returnOrigin = null,
}) => {
  const workspaceUrl = buildFirmUrl(firmSlug, req, returnOrigin);
  const sendPayload = {
    name,
    email,
    xid,
    workspaceUrl,
    firmName,
    authProvider,
    context: req,
  };
  try {
    let emailResult = await emailService.sendFirmSetupEmail(sendPayload);
    if (!emailResult?.success) {
      emailResult = await emailService.sendFirmSetupEmail(sendPayload);
    }

    if (!emailResult?.success) {
      const failureMessage = emailResult.error || 'Unknown email error';
      log.error('[PUBLIC_SIGNUP] Failed to send welcome email:', failureMessage);
      return { success: false, error: failureMessage };
    }

    log.info('[PUBLIC_SIGNUP] Welcome email sent successfully', {
      email,
      firmSlug,
      xid,
      messageId: emailResult?.messageId || null,
    });

    const superadminEmail = process.env.SUPERADMIN_EMAIL_NORMALIZED || process.env.SUPERADMIN_EMAIL;
    if (superadminEmail) {
      try {
        const firmRecord = await Firm.findOne({ firmSlug }).select('firmId name defaultClientId plan billingStatus').lean();
        if (firmRecord) {
          await emailService.sendFirmCreatedEmail(superadminEmail, {
            firmId: firmRecord.firmId,
            firmName: firmRecord.name || firmName,
            defaultClientId: String(firmRecord.defaultClientId || ''),
            adminXID: xid,
            adminEmail: email,
            plan: firmRecord.plan,
            billingStatus: firmRecord.billingStatus,
          }, req).catch((err) => {
            log.error('[PUBLIC_SIGNUP] Failed to send superadmin notification email:', err.message);
          });
        }
      } catch (adminNotifyErr) {
        log.error('[PUBLIC_SIGNUP] Error notifying superadmin of firm creation:', adminNotifyErr.message);
      }
    }
    return {
      success: true,
      messageId: emailResult?.messageId || null,
    };
  } catch (emailError) {
    log.error('[PUBLIC_SIGNUP] Failed to send welcome email:', emailError.message);
    return { success: false, error: emailError.message };
  }
};

const createFirmAndAdmin = async ({
  name,
  email,
  firmName,
  passwordHash = null,
  phone = null,
  authProvider,
  googleSubject = null,
  legalConsent = null,
  session = null,
  req = null,
}) => {
  if (config.strictByos) {
    const byosError = new Error('Cloud storage must be connected');
    byosError.code = 'STORAGE_NOT_CONNECTED';
    byosError.statusCode = 400;
    throw byosError;
  }
  if (!session) {
    throw new Error('Transaction session is required');
  }

  const normalizedEmail = email.toLowerCase().trim();
  const normalizedFirmName = firmName.trim();
  const firmId = await generateFirmId(session);
  let firm = null;
  let firmSlug = null;
  let lastFirmCreateError = null;

  const resolvedLegalConsent = legalConsent || (req ? {
    agreedToPilotTerms: true,
    agreedAt: new Date(),
    ipAddress: req.headers?.['x-forwarded-for']
      ? String(req.headers['x-forwarded-for']).split(',')[0].trim()
      : (req.ip || req.socket?.remoteAddress || '127.0.0.1'),
    userAgent: req.headers?.['user-agent'] || (typeof req.get === 'function' ? req.get('user-agent') : '') || 'System/Direct',
    termsVersion: 'v1.0_pilot_2026',
    privacyVersion: 'v1.0_pilot_2026',
    agreementType: 'PILOT_CLICKWRAP',
  } : null);

  // First 26 founding firms in the Pilot Cohort receive 1 year free with unlimited usage quotas under pilot.
  // Log a pricing-decision milestone alert once we reach 20 onboarded firms.
  // Firms after the 26-firm cohort receive the standard sandbox Pilot fallback until final pricing is launched.
  const firmNumeric = Number(String(firmId || '').replace('FIRM', '')) || 1;
  const isEarlyPioneer = firmNumeric <= PIONEER_COHORT_CONFIG.maxFirms;
  const oneYearFromNow = new Date(Date.now() + PIONEER_COHORT_CONFIG.freeDurationDays * 24 * 60 * 60 * 1000);

  const plan = isEarlyPioneer ? PIONEER_COHORT_CONFIG.plan : 'pilot';
  const maxUsers = isEarlyPioneer ? PIONEER_COHORT_CONFIG.maxUsers : 10;
  const subscriptionStatus = isEarlyPioneer ? 'active' : null;
  const billingStatus = isEarlyPioneer ? PIONEER_COHORT_CONFIG.billingStatus : null;
  const subscriptionExpiresAt = isEarlyPioneer ? oneYearFromNow : null;

  if (firmNumeric >= PIONEER_COHORT_CONFIG.pricingReviewThreshold && firmNumeric <= PIONEER_COHORT_CONFIG.maxFirms) {
    log.warn('[PILOT_MILESTONE_20_FIRMS] Pilot cohort reached pricing review threshold', {
      firmId,
      firmNumeric,
      reviewThreshold: PIONEER_COHORT_CONFIG.pricingReviewThreshold,
      maxFirms: PIONEER_COHORT_CONFIG.maxFirms,
    });
  }

  for (let attempt = 0; attempt < MAX_SLUG_COLLISION_RETRIES; attempt += 1) {
    firmSlug = await generateUniqueSlug(normalizedFirmName, session, attempt);
    try {
      [firm] = await Firm.create([{
        firmId,
        name: normalizedFirmName,
        firmSlug,
        source: 'SELF_SERVE',
        plan,
        maxUsers,
        status: 'active',
        subscriptionStatus,
        billingStatus,
        subscriptionExpiresAt,
        bootstrapStatus: 'PENDING',
        ...(resolvedLegalConsent ? { legalConsent: resolvedLegalConsent } : {}),
      }], { session });
      break;
    } catch (error) {
      const duplicateSlug = error?.code === 11000 && (error?.keyPattern?.firmSlug || String(error?.message || '').includes('firmSlug'));
      if (!duplicateSlug) {
        throw error;
      }
      lastFirmCreateError = error;
    }
  }

  if (!firm) {
    throw lastFirmCreateError || new Error('Unable to create firm with unique slug');
  }

  const defaultClientObjectId = new mongoose.Types.ObjectId();
  await ensureTenantKey(String(defaultClientObjectId), { session });

  const defaultClientId = await generateNextClientId(firm._id, session);
  const [defaultClient] = await Client.create([{
    _id: defaultClientObjectId,
    clientId: defaultClientId,
    firmId: firm._id,
    businessName: normalizedFirmName,
    businessAddress: null,
    primaryContactNumber: normalizePhone(phone) || null,
    businessEmail: normalizedEmail,
    status: 'ACTIVE',
    isActive: true,
    isDefaultClient: true,
    isSystemClient: true,
    isInternal: true,
    createdBySystem: true,
    createdByXid: 'SYSTEM',
    createdBy: 'system',
    firmSlug,
    storageType: 'docketra',
    storageProvider: null,
    storageConfig: null,
  }], { session });
  if (!defaultClient?._id) {
    throw new Error('DEFAULT_CLIENT_CREATION_FAILED');
  }
  log.info('DEFAULT_CLIENT_CREATED', {
    req,
    firmId: String(defaultClient._id),
    clientId: defaultClient.clientId,
  });

  firm.defaultClientId = defaultClient._id;
  await firm.save({ session });

  const adminXID = await generateNextXID(defaultClient._id, session);
  const isGoogleAuth = authProvider === 'google';
  const now = new Date();
  const [adminUser] = await User.create([{
    xID: adminXID,
    name: name.trim(),
    email: normalizedEmail,
    primary_email: normalizedEmail,
    phoneNumber: normalizePhone(phone) || null,
    firmId: defaultClient._id,
    defaultClientId: defaultClient._id,
    isOnboarded: authProvider === 'password' || isGoogleAuth,
    ...coercePrimaryAdminCreationFields({ role: 'PRIMARY_ADMIN' }),
    status: 'active',
    isActive: true,
    isSystem: true,
    emailVerified: true,
    emailVerifiedAt: now,
    verificationMethod: isGoogleAuth ? 'GOOGLE' : 'OTP',
    termsAccepted: true,
    termsAcceptedAt: now,
    termsVersion: legalConsent?.termsVersion || 'v1.0',
    signupIP: req?.ip || resolvedLegalConsent?.ipAddress || null,
    signupUserAgent: req?.headers?.['user-agent'] || resolvedLegalConsent?.userAgent || null,
    ...(resolvedLegalConsent ? { legalConsent: resolvedLegalConsent } : {}),
    passwordSet: authProvider === 'password',
    passwordHash: passwordHash || null,
    mustSetPassword: false,
    mustChangePassword: false,
    inviteSentAt: new Date(),
    authProviders: {
      local: {
        passwordHash: passwordHash || null,
        passwordSet: authProvider === 'password',
      },
      google: {
        googleId: authProvider === 'google' ? googleSubject : null,
        linkedAt: authProvider === 'google' ? now : null,
      },
    },
  }], { session });

  await setupDefaultFirm(defaultClient._id, adminUser, { session });

  firm.bootstrapStatus = 'COMPLETED';
  await firm.save({ session });

  const firmUrl = buildFirmUrl(firmSlug, req);

  return {
    adminXID,
    firmSlug,
    firmUrl,
    firmId: defaultClient._id,
    legacyFirmId: firm._id,
    userId: adminUser._id,
    defaultClientId: defaultClient._id,
  };
};

const createTenant = async ({
  name,
  email,
  firmName,
  passwordHash,
  phone,
  legalConsent = null,
  session,
  req = null,
}) => {
  const existing = await findExistingSignupUser({
    email,
    phone,
    session,
  });

  if (existing) {
    const conflict = new Error('Email or phone number already registered');
    conflict.statusCode = 409;
    throw conflict;
  }

  const created = await createFirmAndAdmin({
    name,
    email,
    firmName,
    passwordHash: passwordHash || null,
    phone: phone || null,
    authProvider: 'password',
    legalConsent,
    session,
    req,
  });

  return {
    xid: created.adminXID,
    firmSlug: created.firmSlug,
    firmUrl: created.firmUrl,
    firmId: created.firmId,
    userId: created.userId,
    defaultClientId: created.defaultClientId,
  };
};

/**
 * Complete signup — transactional firm + admin creation
 * @param {Object} params - { email, firmName }
 * @returns {Promise<Object>} result with xid and firmUrl
 */
const completeSignup = async ({ email, firmName, session, req = null }) => {
  const normalizedEmail = email.toLowerCase().trim();
  const record = await SignupSession.findOne({ email: normalizedEmail, isVerified: true });

  if (!record) {
    return { success: false, status: 400, message: 'No verified signup found. Please complete verification first.' };
  }
  if (resolveConsumedAt(record)) {
    return { success: false, status: 400, message: 'Verification failed' };
  }

  const resolvedFirmName = (firmName || record.firmName || '').trim();
  if (!resolvedFirmName) {
    return { success: false, status: 400, message: 'Firm name is required' };
  }

  try {
    if (record.provider !== 'manual') {
      return { success: false, status: 400, message: 'Unsupported signup provider' };
    }

    const result = await createFirmAndAdmin({
      name: record.name,
      email: normalizedEmail,
      firmName: resolvedFirmName,
      passwordHash: record.passwordHash || null,
      phone: record.phone || null,
      authProvider: 'password',
      legalConsent: record.legalConsent || null,
      session,
      req,
    });
    await SignupSession.deleteOne({ _id: record._id }, { session });
    await logSignupAuthEvent({
      eventType: 'SIGNUP_COMPLETED',
      email: normalizedEmail,
      req,
      metadata: { firmSlug: result.firmSlug },
    });

    // Keep completion flow aligned with OTP verify flow: send immediately.
    await sendSignupWelcomeEmail({
      name: record.name,
      email: normalizedEmail,
      xid: result.adminXID,
      firmName: resolvedFirmName,
      firmSlug: result.firmSlug,
      req,
    });

    return {
      success: true,
      message: 'Signup successful',
      xid: result.adminXID,
      firmUrl: result.firmUrl,
      firmSlug: result.firmSlug,
      redirectPath: `/${result.firmSlug}/login`,
    };
  } catch (error) {
    log.error('[PUBLIC_SIGNUP] Complete signup failed:', error.message);
    return { success: false, status: 500, message: 'Signup failed. Please try again.' };
  }
};

const resendCredentialsEmail = async ({ email, req = null }) => {
  const normalizedEmail = email.toLowerCase().trim();
  const responseMessage = 'If an account exists, credentials have been sent to your email.';

  const adminUser = await User.findOne({
    email: normalizedEmail,
    isSystem: true,
    role: 'PRIMARY_ADMIN',
    status: { $ne: 'deleted' },
  }).select('name email xID firmId').lean();

  if (!adminUser) {
    log.warn('[PUBLIC_SIGNUP] resendCredentials requested for unknown email');
    return { success: true, message: responseMessage };
  }

  const canonicalTenant = await resolveCanonicalTenantFromFirmId(adminUser.firmId);
  if (!canonicalTenant?.firmSlug) {
    log.error('[PUBLIC_SIGNUP] Unable to resend credentials email. Firm context missing.', {
      firmId: adminUser.firmId ? String(adminUser.firmId) : null,
    });
    return { success: true, message: responseMessage };
  }

  const emailResult = await sendSignupWelcomeEmail({
    name: adminUser.name,
    email: normalizedEmail,
    xid: adminUser.xID,
    firmName: canonicalTenant.firmName || 'DocketsHQ Workspace',
    firmSlug: canonicalTenant.firmSlug,
    req,
  });
  if (!emailResult.success) {
    log.error('[PUBLIC_SIGNUP] resendCredentials email delivery failed', {
      firmId: adminUser.firmId ? String(adminUser.firmId) : null,
      reason: emailResult.error || 'Unknown email error',
    });
  }

  return { success: true, message: responseMessage };
};

module.exports = {
  initiateSignup,
  verifyOtp,
  resendOtp,
  createTenant,
  createFirmAndAdmin,
  completeSignup,
  generateOtp,
  isEmailFirmOwner,
  buildFirmUrl,
  resendCredentialsEmail,
  sendSignupWelcomeEmail,
  // Backward-compatible aliases
  initiateManualSignup: initiateSignup,
  verifySignupOtp: verifyOtp,
  resendSignupOtp: resendOtp,
};
