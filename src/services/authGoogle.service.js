const crypto = require('crypto');
const { google } = require('googleapis');

const getGoogleAuthRedirectUri = (env = {}) => (
  env.GOOGLE_AUTH_REDIRECT_URI
  || env.GOOGLE_CALLBACK_URL
  || env.GOOGLE_OAUTH_REDIRECT_URI
  || process.env.GOOGLE_AUTH_REDIRECT_URI
  || process.env.GOOGLE_CALLBACK_URL
  || process.env.GOOGLE_OAUTH_REDIRECT_URI
  || null
);

const getGoogleOAuthClient = (env = {}) => {
  const clientId = env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error('GOOGLE_OAUTH_CONFIG_MISSING');
  }

  const googleAuthRedirectUri = getGoogleAuthRedirectUri(env);
  if (!googleAuthRedirectUri) {
    throw new Error('GOOGLE_AUTH_REDIRECT_URI_MISSING');
  }

  return new google.auth.OAuth2(
    clientId,
    clientSecret,
    googleAuthRedirectUri
  );
};

const signGoogleState = (payload) => {
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', process.env.JWT_SECRET || 'docketshq-google-auth')
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
};

const parseGoogleState = (rawState) => {
  if (!rawState || typeof rawState !== 'string' || !rawState.includes('.')) {
    return null;
  }

  const [encodedPayload, providedSig] = rawState.split('.');
  if (!encodedPayload || !providedSig) {
    return null;
  }

  const expectedSig = crypto
    .createHmac('sha256', process.env.JWT_SECRET || 'docketshq-google-auth')
    .update(encodedPayload)
    .digest('base64url');

  const expectedBuffer = Buffer.from(expectedSig);
  const providedBuffer = Buffer.from(providedSig);

  if (expectedBuffer.length !== providedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, providedBuffer)) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch (_error) {
    return null;
  }
};

/**
 * Decode unverified state strictly to inspect allowlisted routing hints
 * (e.g. forwarding a CUG callback from the shared callback host before the
 * target backend performs full HMAC verification with its own JWT_SECRET).
 */
const peekGoogleStateRouting = (rawState) => {
  if (!rawState || typeof rawState !== 'string' || !rawState.includes('.')) {
    return { returnOrigin: null, targetBackendUrl: null };
  }
  const [encodedPayload] = rawState.split('.');
  if (!encodedPayload) {
    return { returnOrigin: null, targetBackendUrl: null };
  }
  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    return {
      returnOrigin: resolveAllowedFrontendOrigin(parsed?.returnOrigin),
      targetBackendUrl: resolveAllowedBackendOrigin(parsed?.targetBackendUrl),
    };
  } catch (_error) {
    return { returnOrigin: null, targetBackendUrl: null };
  }
};

const KNOWN_FRONTEND_HOSTS = [
  'docketshq.com',
  'www.docketshq.com',
  'app.docketshq.com',
  'cug.docketshq.com',
  'docketshq-cug.web.app',
  'docketshq-cug.firebaseapp.com',
  'docketshq-prod.web.app',
  'docketshq-prod.firebaseapp.com',
  'docketra-cug.web.app',
  'docketra-cug.firebaseapp.com',
  'docketra-prod.web.app',
  'docketra-prod.firebaseapp.com',
];

const KNOWN_BACKEND_HOSTS = [
  'api.docketshq.com',
  'cug-api.docketshq.com',
  'docketshq-api-cug-1078507569854.us-central1.run.app',
  'docketshq-api-1078507569854.us-central1.run.app',
  'docketshq-api-cug-v2of7tewuq-uc.a.run.app',
  'docketshq-api-v2of7tewuq-uc.a.run.app',
];

const isLocalhost = (hostname) => (
  hostname === 'localhost'
  || hostname === '127.0.0.1'
  || hostname === '[::1]'
);

const getConfiguredOrigins = () => {
  const raw = [
    process.env.FRONTEND_ORIGINS,
    process.env.FRONTEND_URL,
    process.env.API_PUBLIC_ORIGIN,
    process.env.RENDER_EXTERNAL_URL,
  ].filter(Boolean).join(',');

  return raw.split(',').map((s) => s.trim()).filter(Boolean);
};

const resolveAllowedOrigin = (candidate, knownHosts) => {
  if (!candidate || typeof candidate !== 'string') return null;
  try {
    const parsed = new URL(candidate);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    const hostname = parsed.hostname.toLowerCase();

    for (const conf of getConfiguredOrigins()) {
      try {
        if (new URL(conf).origin.toLowerCase() === parsed.origin.toLowerCase()) {
          return parsed.origin;
        }
      } catch (_) {}
    }

    if (parsed.protocol === 'https:' && knownHosts.includes(hostname)) {
      return parsed.origin;
    }

    if (process.env.NODE_ENV !== 'production' && isLocalhost(hostname)) {
      return parsed.origin;
    }

    return null;
  } catch (_e) {
    return null;
  }
};

const resolveAllowedFrontendOrigin = (candidate) => resolveAllowedOrigin(candidate, KNOWN_FRONTEND_HOSTS);

const resolveAllowedBackendOrigin = (candidate) => resolveAllowedOrigin(candidate, KNOWN_BACKEND_HOSTS);

const getTargetBackendForOrigin = (frontendOrigin) => {
  if (!frontendOrigin || typeof frontendOrigin !== 'string') return null;
  const lower = frontendOrigin.toLowerCase();
  if (
    lower.includes('docketra-cug')
    || lower.includes('docketshq-cug')
    || lower.includes('cug.docketshq.com')
  ) {
    return 'https://docketshq-api-cug-1078507569854.us-central1.run.app';
  }
  return null;
};

const getBackendOriginFromReq = (req) => {
  if (!req) return null;
  const host = String(req.get ? req.get('host') : req.headers?.host || '').trim();
  const proto = String(req.protocol || (req.headers && req.headers['x-forwarded-proto']) || 'https').trim().split(',')[0];
  if (host) {
    const candidate = `${proto}://${host}`;
    const resolved = resolveAllowedBackendOrigin(candidate);
    if (resolved) return resolved;
  }
  return resolveAllowedBackendOrigin(process.env.API_PUBLIC_ORIGIN);
};

const GOOGLE_AUTH_STATE_TTL_MS = 10 * 60 * 1000;
const GOOGLE_EXCHANGE_TOKEN_TTL_MINUTES = 5;
const DEFAULT_PUBLIC_FRONTEND_ORIGIN = 'https://docketshq.com';

const createAuthGoogleHandlers = (deps) => {
  const {
    env = {},
    mongoose,
    models: { User, Firm, Client, LoginSession },
    services: { signupService, emailService, authSessionService },
    utils: {
      ensureGoogleAuthEnabled,
      normalizeFirmSlug,
      resolveTenantBySlug,
      resolveCanonicalTenantForUser,
      isActiveStatus,
      ensureCanonicalXid,
      generateLoginSessionToken,
      hashLoginSessionToken,
      buildSuccessfulLoginPayload,
      log,
      getGoogleOAuthClient: injectedGetGoogleOAuthClient = getGoogleOAuthClient,
    },
  } = deps;

  const redirectGoogleResult = (res, params = {}, returnOrigin = null) => {
    const allowedOrigin = resolveAllowedFrontendOrigin(returnOrigin);
    const configuredFallback = resolveAllowedFrontendOrigin(process.env.FRONTEND_URL);
    const defaultOrigin = process.env.NODE_ENV === 'production'
      ? DEFAULT_PUBLIC_FRONTEND_ORIGIN
      : 'http://localhost:5173';
    const base = allowedOrigin || configuredFallback || defaultOrigin;
    const target = new URL('/oauth/post-auth', base);
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        target.searchParams.set(key, String(value));
      }
    });

    return res.redirect(target.toString());
  };

  const resolveClientIp = (req) => (
    req.headers?.['x-forwarded-for']
      ? String(req.headers['x-forwarded-for']).split(',')[0].trim()
      : (req.ip || '127.0.0.1')
  );

  const buildGoogleLinkedAuthProviders = (user, googleId, linkedAt = new Date()) => ({
    ...(user?.authProviders || {}),
    google: {
      ...((user?.authProviders || {}).google || {}),
      googleId,
      linkedAt,
    },
  });

  const issueGoogleExchangeToken = async ({ userId, firmId, xID }) => {
    const exchangeToken = generateLoginSessionToken();
    await LoginSession.deleteMany({ userId, consumedAt: null });
    await LoginSession.create({
      tokenHash: hashLoginSessionToken(exchangeToken),
      userId,
      firmId,
      xID,
      expiresAt: new Date(Date.now() + GOOGLE_EXCHANGE_TOKEN_TTL_MINUTES * 60 * 1000),
      consumedAt: null,
    });
    return exchangeToken;
  };

  const provisionGoogleWorkspaceAccount = async ({
    req,
    name,
    email,
    firmName,
    phone,
    googleSubject,
    returnOrigin = null,
  }) => {
    const session = await mongoose.startSession();
    let created = null;
    try {
      await session.withTransaction(async () => {
        created = await signupService.createFirmAndAdmin({
          name: name || 'Primary Admin',
          email,
          firmName,
          phone: phone || null,
          authProvider: 'google',
          googleSubject,
          legalConsent: {
            agreedToPilotTerms: true,
            agreedAt: new Date(),
            ipAddress: resolveClientIp(req),
            userAgent: req.headers?.['user-agent'] || 'Google OAuth',
            termsVersion: 'v1.0_pilot_2026',
            privacyVersion: 'v1.0_pilot_2026',
            agreementType: 'PILOT_CLICKWRAP',
          },
          session,
          req,
        });
      });
    } finally {
      await session.endSession();
    }

    if (!created) {
      return null;
    }

    const welcomeEmailResult = await signupService.sendSignupWelcomeEmail({
      name: name || 'Primary Admin',
      email,
      xid: created.adminXID,
      firmName,
      firmSlug: created.firmSlug,
      authProvider: 'google',
      req,
      returnOrigin,
    });
    if (welcomeEmailResult && welcomeEmailResult.success === false) {
      log.warn('[AUTH][provisionGoogleWorkspaceAccount] Welcome email dispatch failed', {
        firmSlug: created.firmSlug,
        adminXID: created.adminXID,
        error: welcomeEmailResult.error || 'unknown',
      });
    }

    const exchangeToken = await issueGoogleExchangeToken({
      userId: created.userId,
      firmId: created.firmId,
      xID: created.adminXID,
    });

    return { created, exchangeToken };
  };

  const startGoogleAuth = async (req, res) => {
    try {
      ensureGoogleAuthEnabled();
      const intent = String(req.query?.intent || 'login').trim().toLowerCase();
      const firmSlug = normalizeFirmSlug(req.query?.firmSlug || '');
      const setupToken = String(req.query?.setupToken || '').trim();
      const firmName = String(req.query?.firmName || '').trim();
      const phone = String(req.query?.phone || '').trim();
      const agreedToPilotTerms = req.query?.agreedToPilotTerms === 'true' || req.query?.agreedToPilotTerms === true;

      if (!['login', 'signup'].includes(intent)) {
        return res.status(400).json({ success: false, message: 'Invalid Google auth intent.' });
      }

      if (intent === 'login' && !firmSlug) {
        return res.status(400).json({ success: false, message: 'firmSlug is required for Google auth.' });
      }

      if (intent === 'signup' && setupToken && !firmSlug) {
        return res.status(400).json({ success: false, message: 'firmSlug is required for setup flow.' });
      }

      const candidateOrigin = req.query?.returnTo || req.query?.frontendUrl || req.headers?.origin || req.headers?.referer;
      const returnOrigin = resolveAllowedFrontendOrigin(candidateOrigin)
        || resolveAllowedFrontendOrigin(process.env.FRONTEND_URL)
        || DEFAULT_PUBLIC_FRONTEND_ORIGIN;

      const targetBackendUrl = getBackendOriginFromReq(req)
        || getTargetBackendForOrigin(returnOrigin)
        || null;

      const isWorkspaceSignup = intent === 'signup' && !setupToken;

      const oauthClient = injectedGetGoogleOAuthClient(env);
      const state = signGoogleState({
        nonce: crypto.randomUUID(),
        intent,
        mode: isWorkspaceSignup ? 'workspace_signup' : (setupToken ? 'invite_setup' : 'login'),
        firmSlug: firmSlug || null,
        setupToken: setupToken || null,
        firmName: firmName || null,
        phone: phone || null,
        agreedToPilotTerms,
        returnOrigin,
        targetBackendUrl,
        issuedAt: Date.now(),
      });

      const authUrl = oauthClient.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        scope: ['openid', 'email', 'profile'],
        state,
      });

      return res.redirect(authUrl);
    } catch (error) {
      if (error?.code === 'FEATURE_DISABLED' || error?.statusCode === 503) {
        return res.status(503).json({ success: false, message: 'Google auth is currently disabled.' });
      }
      return res.status(500).json({ success: false, message: 'Unable to start Google auth flow.' });
    }
  };

  const handleGoogleWorkspaceSignupCallback = async ({
    req,
    respond,
    state,
    googleSub,
    googleEmail,
    googleName,
    resolvedFirmSlug,
    returnOrigin = null,
  }) => {
    const existingUser = await User.findOne({
      email: googleEmail,
      status: { $ne: 'deleted' },
    });

    if (existingUser) {
      if (existingUser.lockedByAdmin) {
        const primaryAdmin = await User.findOne({ firmId: existingUser.firmId, isPrimaryAdmin: true, status: { $ne: 'deleted' } }).select('email');
        return respond({
          error: 'ACCOUNT_LOCKED_BY_ADMIN',
          primaryAdminEmail: primaryAdmin?.email || '',
          firmSlug: resolvedFirmSlug,
        });
      }

      const tenantContext = await resolveCanonicalTenantForUser(existingUser);
      if (!tenantContext || !isActiveStatus(tenantContext.status)) {
        return respond({
          error: 'FIRM_INACTIVE',
          firmSlug: tenantContext?.firmSlug || resolvedFirmSlug || null,
        });
      }

      if (!existingUser.authProviders?.google?.googleId) {
        existingUser.authProviders = buildGoogleLinkedAuthProviders(existingUser, googleSub);
        await existingUser.save();
      }

      await ensureCanonicalXid(existingUser);
      const exchangeToken = await issueGoogleExchangeToken({
        userId: existingUser._id,
        firmId: existingUser.firmId,
        xID: existingUser.xID || existingUser.xid,
      });

      return respond({
        exchangeToken,
        firmSlug: tenantContext.firmSlug,
        mode: 'login',
      });
    }

    const firmName = String(state.firmName || '').trim();
    if (firmName) {
      const provisioned = await provisionGoogleWorkspaceAccount({
        req,
        name: googleName,
        email: googleEmail,
        firmName,
        phone: state.phone || null,
        googleSubject: googleSub,
        returnOrigin,
      });
      if (!provisioned) {
        return respond({ error: 'SIGNUP_FAILED' });
      }

      return respond({
        exchangeToken: provisioned.exchangeToken,
        firmSlug: provisioned.created.firmSlug,
        mode: 'signup',
      });
    }

    const googlePendingToken = signGoogleState({
      googleSub,
      googleEmail,
      googleName: googleName || '',
      phone: state.phone || '',
      purpose: 'google_workspace_signup',
      issuedAt: Date.now(),
    });

    return respond({
      mode: 'signup_pending',
      googlePendingToken,
      name: googleName || '',
      email: googleEmail,
    });
  };

  const handleGoogleTenantAuthCallback = async ({
    respond,
    intent,
    state,
    resolvedFirmSlug,
    googleSub,
    googleEmail,
  }) => {
    const tenant = await resolveTenantBySlug(resolvedFirmSlug);
    if (!tenant || !isActiveStatus(tenant.status)) {
      return respond({ error: 'FIRM_INACTIVE', firmSlug: resolvedFirmSlug });
    }

    const tenantCandidateIds = [
      tenant.tenantId,
      tenant.defaultClientId,
      tenant.legacyFirmId,
      tenant.ownershipFirmId,
    ].filter(Boolean);

    const tenantScopedUserQuery = {
      email: googleEmail,
      status: { $ne: 'deleted' },
      $or: [
        { firmId: { $in: tenantCandidateIds } },
        { defaultClientId: { $in: tenantCandidateIds } },
      ],
    };

    let user = null;

    if (intent === 'signup') {
      const setupTokenHash = emailService.hashToken(String(state.setupToken || ''));
      const now = new Date();
      user = await User.findOne({
        ...tenantScopedUserQuery,
        setupTokenUsedAt: null,
        $or: [
          { setupTokenHash },
          { passwordSetupTokenHash: setupTokenHash },
        ],
      });

      const tokenExpiresAt = user?.setupTokenExpiresAt || user?.passwordSetupExpires || null;
      if (!user || !tokenExpiresAt || tokenExpiresAt < now) {
        return respond({ error: 'SETUP_TOKEN_INVALID', firmSlug: resolvedFirmSlug });
      }

      user.status = 'active';
      user.isActive = true;
      user.setupTokenUsedAt = now;
      user.setupTokenHash = null;
      user.setupTokenExpiresAt = null;
      user.passwordSetupTokenHash = null;
      user.passwordSetupExpires = null;
      user.mustSetPassword = false;
      user.mustChangePassword = false;
      user.passwordSetAt = now;
      user.emailVerified = true;
      user.emailVerifiedAt = now;
      user.verificationMethod = 'GOOGLE';
      user.authProviders = buildGoogleLinkedAuthProviders(user, googleSub, now);
      await user.save();

      if (tenant.legacyFirmId) {
        await Firm.updateOne(
          { _id: tenant.legacyFirmId, status: 'pending_setup' },
          { $set: { status: 'active' } }
        );
      }
      if (tenant.tenantId) {
        await Client.updateOne(
          { _id: tenant.tenantId, status: { $in: ['pending_setup', 'PENDING'] } },
          { $set: { status: 'ACTIVE' } }
        );
      }
    } else {
      user = await User.findOne(tenantScopedUserQuery);

      if (!user || !isActiveStatus(user.status) || !user.isActive) {
        return respond({ error: 'ACCOUNT_NOT_FOUND', firmSlug: resolvedFirmSlug });
      }

      if (user.lockedByAdmin) {
        const primaryAdmin = await User.findOne({
          $or: [
            { firmId: { $in: tenantCandidateIds } },
            { defaultClientId: { $in: tenantCandidateIds } },
          ],
          isPrimaryAdmin: true,
          status: { $ne: 'deleted' },
        }).select('email');
        return respond({
          error: 'ACCOUNT_LOCKED_BY_ADMIN',
          primaryAdminEmail: primaryAdmin?.email || '',
          firmSlug: resolvedFirmSlug,
        });
      }

      const existingGoogleId = String(user?.authProviders?.google?.googleId || '').trim();
      if (existingGoogleId && existingGoogleId !== googleSub) {
        return respond({ error: 'GOOGLE_ACCOUNT_MISMATCH', firmSlug: resolvedFirmSlug });
      }

      if (!existingGoogleId) {
        user.authProviders = buildGoogleLinkedAuthProviders(user, googleSub);
        await user.save();
      }
    }

    await ensureCanonicalXid(user);
    const exchangeToken = await issueGoogleExchangeToken({
      userId: user._id,
      firmId: user.firmId,
      xID: user.xID || user.xid,
    });

    return respond({
      exchangeToken,
      firmSlug: resolvedFirmSlug,
      mode: intent,
    });
  };

  const googleAuthCallback = async (req, res) => {
    let resolvedFirmSlug = null;
    let returnOrigin = null;
    const respond = (params) => redirectGoogleResult(res, params, returnOrigin);

    try {
      ensureGoogleAuthEnabled();
      const rawState = String(req.query?.state || '');
      const code = String(req.query?.code || '').trim();
      const oauthError = String(req.query?.error || '').trim();
      const state = parseGoogleState(rawState);
      const routingHints = state
        ? {
            returnOrigin: resolveAllowedFrontendOrigin(state.returnOrigin),
            targetBackendUrl: resolveAllowedBackendOrigin(state.targetBackendUrl),
          }
        : peekGoogleStateRouting(rawState);

      returnOrigin = routingHints.returnOrigin || null;

      // Cross-backend callback delegation:
      // Forward to the allowlisted target backend (which verifies state HMAC with its own JWT_SECRET).
      const targetBackendUrl = routingHints.targetBackendUrl || getTargetBackendForOrigin(returnOrigin);
      const currentBackendOrigin = getBackendOriginFromReq(req);

      if (targetBackendUrl && currentBackendOrigin && targetBackendUrl !== currentBackendOrigin) {
        const redirectTarget = new URL('/api/auth/google/callback', targetBackendUrl);
        if (code) redirectTarget.searchParams.set('code', code);
        if (oauthError) redirectTarget.searchParams.set('error', oauthError);
        if (rawState) redirectTarget.searchParams.set('state', rawState);
        return res.redirect(redirectTarget.toString());
      }

      if (oauthError) {
        return respond({ error: oauthError, firmSlug: state?.firmSlug || null });
      }

      if (!code || !state) {
        return respond({ error: 'INVALID_REQUEST' });
      }

      if (!state.issuedAt || (Date.now() - Number(state.issuedAt)) > GOOGLE_AUTH_STATE_TTL_MS) {
        return respond({ error: 'STATE_EXPIRED', firmSlug: state?.firmSlug || null });
      }

      const intent = String(state.intent || '').toLowerCase();
      resolvedFirmSlug = normalizeFirmSlug(state.firmSlug || '');
      const isWorkspaceSignup = intent === 'signup' && !state.setupToken;

      if (!isWorkspaceSignup && (!['login', 'signup'].includes(intent) || !resolvedFirmSlug)) {
        return respond({ error: 'INVALID_REQUEST' });
      }

      const oauthClient = injectedGetGoogleOAuthClient(env);
      const { tokens } = await oauthClient.getToken(code);
      oauthClient.setCredentials(tokens);

      const ticket = await oauthClient.verifyIdToken({
        idToken: tokens.id_token,
        audience: process.env.GOOGLE_CLIENT_ID,
      });
      const profile = ticket.getPayload();
      const googleSub = String(profile?.sub || '').trim();
      const googleEmail = String(profile?.email || '').trim().toLowerCase();
      const googleName = String(profile?.name || profile?.given_name || '').trim();
      const emailVerified = profile?.email_verified === true;

      if (!googleSub || !googleEmail || !emailVerified) {
        return respond({ error: 'GOOGLE_IDENTITY_INVALID', firmSlug: resolvedFirmSlug });
      }

      if (isWorkspaceSignup) {
        return await handleGoogleWorkspaceSignupCallback({
          req,
          respond,
          state,
          googleSub,
          googleEmail,
          googleName,
          resolvedFirmSlug,
          returnOrigin,
        });
      }

      return await handleGoogleTenantAuthCallback({
        respond,
        intent,
        state,
        resolvedFirmSlug,
        googleSub,
        googleEmail,
      });
    } catch (error) {
      log.error('[AUTH][googleAuthCallback] Google auth callback failed', error);
      return respond({ error: 'GOOGLE_AUTH_FAILED', firmSlug: resolvedFirmSlug });
    }
  };

  const completeGoogleSignup = async (req, res) => {
    try {
      ensureGoogleAuthEnabled();
      const googlePendingToken = String(req.body?.googlePendingToken || '').trim();
      const firmName = String(req.body?.firmName || '').trim();
      const phone = String(req.body?.phone || '').trim();

      if (!googlePendingToken) {
        return res.status(400).json({ success: false, message: 'googlePendingToken is required.' });
      }
      if (!firmName) {
        return res.status(400).json({ success: false, message: 'Firm name is required.' });
      }

      const payload = parseGoogleState(googlePendingToken);
      if (!payload || payload.purpose !== 'google_workspace_signup') {
        return res.status(400).json({ success: false, message: 'Invalid or expired Google signup session. Please try again.' });
      }

      if (!payload.issuedAt || (Date.now() - Number(payload.issuedAt)) > GOOGLE_AUTH_STATE_TTL_MS) {
        return res.status(400).json({ success: false, message: 'Google signup session expired. Please sign in with Google again.' });
      }

      const googleEmail = String(payload.googleEmail || '').trim().toLowerCase();
      const googleSub = String(payload.googleSub || '').trim();
      const googleName = String(payload.googleName || '').trim();
      const resolvedPhone = phone || String(payload.phone || '').trim() || null;

      if (!googleEmail || !googleSub) {
        return res.status(400).json({ success: false, message: 'Invalid Google identity in session.' });
      }

      const existing = await User.findOne({
        email: googleEmail,
        status: { $ne: 'deleted' },
      });
      if (existing) {
        return res.status(409).json({ success: false, message: 'An account with this Google email already exists.' });
      }

      const provisioned = await provisionGoogleWorkspaceAccount({
        req,
        name: googleName,
        email: googleEmail,
        firmName,
        phone: resolvedPhone,
        googleSubject: googleSub,
      });
      if (!provisioned) {
        return res.status(500).json({ success: false, message: 'Failed to create firm and admin.' });
      }

      const { created, exchangeToken } = provisioned;
      return res.status(201).json({
        success: true,
        message: 'Workspace created successfully with Google authentication.',
        data: {
          exchangeToken,
          firmSlug: created.firmSlug,
          firmUrl: created.firmUrl,
          xid: created.adminXID,
        },
      });
    } catch (error) {
      log.error('[AUTH][completeGoogleSignup] Error completing Google signup', error);
      return res.status(500).json({ success: false, message: 'Unable to complete workspace setup right now.' });
    }
  };

  const exchangeGoogleAuth = async (req, res) => {
    try {
      const exchangeToken = String(req.body?.exchangeToken || '').trim();
      if (!exchangeToken) {
        return res.status(400).json({ success: false, message: 'exchangeToken is required.' });
      }

      const session = await LoginSession.findOne({
        tokenHash: hashLoginSessionToken(exchangeToken),
        consumedAt: null,
        expiresAt: { $gt: new Date() },
      });

      if (!session) {
        return res.status(401).json({ success: false, message: 'Invalid or expired Google login token.' });
      }

      const user = await User.findOne({
        _id: session.userId,
        $or: [
          { firmId: session.firmId },
          { defaultClientId: session.firmId },
        ],
        status: 'active',
        isActive: true,
      });

      if (!user) {
        return res.status(401).json({ success: false, message: 'Invalid authentication token.' });
      }

      await LoginSession.updateOne(
        { _id: session._id, consumedAt: null },
        { $set: { consumedAt: new Date() } }
      );

      const response = await buildSuccessfulLoginPayload(req, user, {
        authMethod: 'Google OAuth',
        resource: 'auth/google/exchange',
        mfaRequired: false,
      });

      authSessionService.setAuthCookies(res, {
        accessToken: response.accessToken,
        refreshToken: response.refreshToken,
      });

      const responseBody = { ...response };
      delete responseBody.accessToken;
      delete responseBody.refreshToken;

      return res.json(responseBody);
    } catch (error) {
      return res.status(500).json({ success: false, message: 'Google sign-in failed.' });
    }
  };

  return {
    startGoogleAuth,
    googleAuthCallback,
    completeGoogleSignup,
    exchangeGoogleAuth,
  };
};

module.exports = {
  getGoogleAuthRedirectUri,
  getGoogleOAuthClient,
  signGoogleState,
  parseGoogleState,
  peekGoogleStateRouting,
  resolveAllowedFrontendOrigin,
  resolveAllowedBackendOrigin,
  getTargetBackendForOrigin,
  getBackendOriginFromReq,
  createAuthGoogleHandlers,
  KNOWN_FRONTEND_HOSTS,
  KNOWN_BACKEND_HOSTS,
};
