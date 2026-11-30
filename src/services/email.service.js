/**
 * Email Service for DocketsHQ
 * 
 * Sends transactional emails for authentication and user management
 * Uses Brevo Transactional Email API in production, console logging in development
 * 
 * Environment detection: process.env.NODE_ENV === 'production'
 */

const crypto = require('crypto');
const https = require('https');
const log = require('../utils/log');
const { getSession } = require('../utils/getSession');
const { enqueueOutbox } = require('./outbox.service');
const {
  checkAndIncrementEmailBudget,
  rollbackEmailBudget,
  getDailyEmailBudgetStatus,
} = require('./emailBudget.service');

// Constants
const BREVO_MESSAGE_ID_FALLBACK = 'brevo-email-sent';
const { normalizeFirmSlug } = require('../utils/slugify');

const resolveMailFrom = () => process.env.MAIL_FROM || process.env.SMTP_FROM || process.env.EMAIL_FROM;

const resolveDefaultFrontendUrl = () => {
  const configured = String(process.env.FRONTEND_URL || '').trim();
  if (configured) return configured.replace(/\/+$/, '');
  return process.env.NODE_ENV === 'production' ? 'https://docketshq.com' : 'http://localhost:3000';
};

const shouldUseTransactionalEmail = () => {
  if (process.env.NODE_ENV === 'test') return false;
  if (String(process.env.EMAIL_DELIVERY_MODE || '').trim().toLowerCase() === 'console') return false;
  return process.env.NODE_ENV === 'production' || Boolean(process.env.BREVO_API_KEY);
};

/**
 * Parse MAIL_FROM format "Name <email@domain>" into structured sender object
 * @param {string} mailFrom - Email in format "Name <email@domain>" or just "email@domain"
 * @returns {Object} { name, email }
 * @throws {Error} If format is invalid
 */
const parseSender = (mailFrom) => {
  if (!mailFrom || typeof mailFrom !== 'string') {
    throw new Error('MAIL_FROM must be a valid string');
  }
  
  const trimmed = mailFrom.trim();
  
  // Format: "Name <email@domain>"
  const match = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
  
  if (match) {
    const name = match[1].trim().replace(/^["']|["']$/g, ''); // Remove quotes if present
    const email = match[2].trim();
    
    // Validate email format
    if (!email.includes('@')) {
      throw new Error(`Invalid email format in MAIL_FROM: "${email}"`);
    }
    
    return { name, email };
  }
  
  // Format: just "email@domain"
  if (trimmed.includes('@')) {
    return {
      name: process.env.APP_NAME || 'DocketsHQ',
      email: trimmed
    };
  }
  
  throw new Error(`Invalid MAIL_FROM format: "${mailFrom}". Expected "Name <email@domain>" or "email@domain"`);
};

/**
 * Mask email address for secure logging
 * Example: user@example.com -> us***@example.com
 */
const maskEmail = (email) => {
  if (!email || typeof email !== 'string') return 'unknown';
  
  const parts = email.split('@');
  if (parts.length !== 2) return 'invalid-email';
  
  const localPart = parts[0];
  const domain = parts[1];
  
  // Show first 2 characters, mask the rest
  const masked = localPart.length > 2 
    ? localPart.substring(0, 2) + '***' 
    : '***';
  
  return `${masked}@${domain}`;
};

/**
 * Send email via Brevo Transactional Email API
 * @param {Object} options - Email options { to, subject, html, text, attachments }
 * @returns {Promise<Object>} Result object with success status and messageId
 */
const sendTransactionalEmail = async ({ to, subject, html, text, attachments, replyTo }) => {
  const apiKey = process.env.BREVO_API_KEY;
  const mailFrom = resolveMailFrom();
  
  if (!apiKey) {
    throw new Error('BREVO_API_KEY is not configured');
  }
  
  if (!mailFrom) {
    throw new Error('MAIL_FROM, SMTP_FROM, or EMAIL_FROM is not configured');
  }

  // Circuit breaker: protect Brevo free tier limit (300/day) with a hard daily safety cap
  const budget = await checkAndIncrementEmailBudget();
  if (!budget.allowed) {
    log.error(`[EMAIL] Daily email budget cap reached (${budget.count}/${budget.cap} on ${budget.date}). Brevo send blocked to prevent quota exhaustion.`);
    throw new Error(`EMAIL_DAILY_BUDGET_EXCEEDED: Daily limit of ${budget.cap} emails reached to protect Brevo quota.`);
  }
  
  // Parse sender from MAIL_FROM format
  const sender = parseSender(mailFrom);
  
  log.info(`[EMAIL] Using sender: ${sender.name} <${sender.email}>`);
  log.info(`[EMAIL] Sending email via Brevo API`);
  
  const payloadData = {
    sender: {
      name: sender.name,
      email: sender.email
    },
    to: [{ email: to }],
    subject: subject,
    htmlContent: html,
    textContent: text
  };

  if (replyTo) {
    payloadData.replyTo = replyTo;
  }

  if (attachments && Array.isArray(attachments)) {
    payloadData.attachment = attachments;
  }
  
  const payload = JSON.stringify(payloadData);
  
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'api.brevo.com',
      port: 443,
      path: '/v3/smtp/email',
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    };
    
    const req = https.request(options, (res) => {
      let data = '';
      
      res.on('data', (chunk) => {
        data += chunk;
      });
      
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const response = JSON.parse(data);
            resolve({ success: true, messageId: response.messageId });
          } catch (e) {
            resolve({ success: true, messageId: BREVO_MESSAGE_ID_FALLBACK });
          }
        } else {
          void rollbackEmailBudget();
          reject(new Error(`Brevo API error: ${res.statusCode} - ${data}`));
        }
      });
    });
    
    req.on('error', (error) => {
      void rollbackEmailBudget();
      reject(new Error(`Failed to send email via Brevo: ${error.message}`));
    });
    
    req.write(payload);
    req.end();
  });
};

/**
 * Send email via Brevo API or log to console
 * Production: Use Brevo Transactional Email API
 * Development: Log to console only
 * @param {Object} mailOptions - Email options (to, subject, html, text, attachments)
 * @param {Object} context - Request context for side-effect queueing (optional):
 *   - _pendingSideEffects: Array to store pending effects
 *   - transactionActive: boolean
 *   - transactionCommitted: boolean
 *   - requestId: string (for logging)
 * @returns {Promise<Object>} Result object with success status and messageId
 */
const { allow, recordFailure, recordSuccess } = require('./circuitBreaker.service');

const sendEmailNow = async (mailOptions) => {
  const maskedEmail = maskEmail(mailOptions.to);
  if (!allow('smtp')) {
    throw new Error('SMTP_CIRCUIT_OPEN');
  }

  if (shouldUseTransactionalEmail()) {
    try {
      log.info(`[EMAIL] Sending email via Brevo API to ${maskedEmail}`);
      const result = await sendTransactionalEmail({
        to: mailOptions.to,
        subject: mailOptions.subject,
        html: mailOptions.html,
        text: mailOptions.text,
        attachments: mailOptions.attachments,
        replyTo: mailOptions.replyTo
      });
      recordSuccess('smtp');
      log.info(`[EMAIL] Email sent successfully via Brevo: ${result.messageId || 'sent'}`);
      return result;
    } catch (error) {
      recordFailure('smtp');
      log.error(`[EMAIL] Failed to send email via Brevo: ${error.message}`);
      throw new Error(`Failed to send email: ${error?.message || 'Please check server logs for details.'}`);
    }
  }

  log.info('\n========================================');
  log.info('📧 EMAIL (Development Mode - Console Only)');
  log.info('========================================');
  log.info(`To: ${mailOptions.to} (masked: ${maskedEmail})`);
  log.info(`Subject: ${mailOptions.subject}`);
  if (mailOptions.attachments && mailOptions.attachments.length > 0) {
    log.info(`Attachments: ${mailOptions.attachments.map(a => a.name).join(', ')}`);
  }
  log.info('----------------------------------------');
  log.info(mailOptions.text || mailOptions.html);
  log.info('----------------------------------------');
  log.info('Note: Development mode active. Emails are logged to console only.');
  log.info('Set BREVO_API_KEY plus MAIL_FROM, SMTP_FROM, or EMAIL_FROM to enable email delivery.');
  log.info('========================================\n');
  recordSuccess('smtp');
  return { success: true, console: true };
};

const sendEmail = async (mailOptions, context = null) => {
  const maskedEmail = maskEmail(mailOptions.to);
  const session = getSession(context);
  const entry = await enqueueOutbox({
    type: 'EMAIL',
    payload: {
      mailOptions,
      toMasked: maskedEmail,
      subject: mailOptions.subject,
    },
    requestId: context?.requestId || null,
    session,
  });

  return {
    success: true,
    queued: true,
    messageId: entry?._id?.toString?.() || null,
  };
};

const sendDirectAuthEmail = async ({
  to,
  subject,
  html,
  text,
  attachments,
  otp = false,
}) => {
  if (otp) {
    log.info('OTP_EMAIL_DIRECT_SEND', {
      email: to,
      provider: 'brevo',
    });
  } else {
    log.info('AUTH_EMAIL_DIRECT_SEND', {
      email: to,
      subject,
      provider: 'brevo',
    });
  }

  return sendEmailNow({ to, subject, html, text, attachments });
};

/**
 * Generate a cryptographically secure random token
 * @returns {string} Random token (32 bytes as hex string)
 */
const generateSecureToken = () => {
  return crypto.randomBytes(32).toString('hex');
};

/**
 * Hash a token for secure storage
 * @param {string} token - Plain text token
 * @returns {string} Hashed token
 */
const hashToken = (token) => {
  return crypto.createHash('sha256').update(token).digest('hex');
};

/**
 * Send password setup email (Invite email for new users)
 * @param {Object} options - Email options
 * @param {string} options.email - Recipient email
 * @param {string} options.name - User's name
 * @param {string} options.token - Password setup token (plain text)
 * @param {string} options.xID - User's xID (for reference)
 * @param {string} [options.firmSlug] - Firm slug for firm-specific URL (optional)
 * @param {string} [options.frontendUrl] - Base URL of frontend application
 * @param {Object} [options.context] - Request context for side-effect queueing
 * @returns {Promise<Object>} Result object with success status.
 * NOTE: Callers must check the return value. This helper returns { success: false, error }
 * without throwing when firm context is missing. Callers should log a warning and continue.
 */
const resolveInviteRoleLabel = (role) => {
  const normalized = String(role || '').trim().toUpperCase();
  if (normalized === 'USER') return 'Employee';
  if (normalized === 'ADMIN') return 'Admin';
  if (normalized === 'MANAGER') return 'Manager';
  if (normalized === 'PRIMARY_ADMIN') return 'Primary Admin';
  if (normalized === 'EMPLOYEE') return 'Employee';
  if (normalized === 'STAFF') return 'Staff';
  return normalized ? normalized.replace(/_/g, ' ') : 'Staff';
};

const sendPasswordSetupEmail = async ({ 
  email, 
  name, 
  token, 
  xID, 
  firmSlug = null, 
  frontendUrl = resolveDefaultFrontendUrl(),
  context = null,
  role = 'STAFF',
  firmName = null,
  invitedBy = null,
}) => {
  const normalizedFirmSlug = normalizeFirmSlug(firmSlug);
  const setupLink = normalizedFirmSlug
    ? `${frontendUrl}/${normalizedFirmSlug}/setup-password?token=${token}`
    : `${frontendUrl}/setup-password?token=${token}`;
  const firmLoginUrl = normalizedFirmSlug ? `${frontendUrl}/${normalizedFirmSlug}/login` : null;
  const normalizedRole = String(role || '').trim().toUpperCase();
  const isAdminInvite = normalizedRole === 'ADMIN';

  const subject = isAdminInvite
    ? 'Set up your DocketsHQ Admin Account'
    : "You're invited to join your firm on DocketsHQ";

  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2>Hello ${name},</h2>
      <p>${isAdminInvite ? 'Your admin account has been created.' : 'Your firm administrator has invited you to join the team.'}</p>
      <p><strong>Invited by:</strong> ${invitedBy || 'Firm Administrator'}</p>
      <p><strong>Firm:</strong> ${firmName || 'Your Firm'}</p>
      <p><strong>Role:</strong> ${resolveInviteRoleLabel(normalizedRole)}</p>
      <p><strong>Employee ID:</strong> ${xID}</p>
      <p>Please set your password to activate your account.</p>
      <p style="margin: 20px 0;">
        <a href="${setupLink}" style="background-color: #4CAF50; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">Set Your Password</a>
      </p>
      <p style="color: #666; font-size: 14px;">Or copy this link: ${setupLink}</p>
      ${firmLoginUrl ? `<p><strong>Your Firm Login URL:</strong> <a href="${firmLoginUrl}" style="color: #2196F3; text-decoration: none;">${firmLoginUrl}</a></p>` : ''}
      <p style="color: #d32f2f;">⚠️ This link will expire in 48 hours for security reasons.</p>
      <p>Best regards,<br>DocketsHQ Team</p>
    </div>
  `;

  const textContent = `
Hello ${name},

${isAdminInvite ? 'Your admin account has been created.' : 'Your firm administrator has invited you to join the team.'}

Invited by: ${invitedBy || 'Firm Administrator'}
Firm: ${firmName || 'Your Firm'}
Role: ${resolveInviteRoleLabel(normalizedRole)}
Employee ID: ${xID}

Please set your password to activate your account.
${setupLink}

${firmLoginUrl ? `Your Firm Login URL:
${firmLoginUrl}

` : ''}⚠️ This link will expire in 48 hours for security reasons.

Best regards,
DocketsHQ Team
  `.trim();

  return await sendDirectAuthEmail({
    to: email,
    subject,
    html: htmlContent,
    text: textContent,
  });
};

const sendPasswordSetupReminderEmail = async ({ 
  email, 
  name, 
  token, 
  xID, 
  firmSlug = null, 
  frontendUrl = resolveDefaultFrontendUrl(),
  req = null,
  role = 'STAFF',
  firmName = null,
  invitedBy = null,
}) => {
  return sendPasswordSetupEmail({
    email,
    name,
    token,
    xID,
    firmSlug,
    frontendUrl,
    role,
    firmName,
    invitedBy,
  });
};

/**
 * Send password reset email (for first login flow)
 * @param {string} email - Recipient email
 * @param {string} name - User's name
 * @param {string} token - Password reset token (plain text)
 * @param {string} frontendUrl - Base URL of frontend application
 * @returns {Promise<Object>} Result object with success status
 */
const sendPasswordResetEmail = async (email, name, token, frontendUrl = resolveDefaultFrontendUrl()) => {
  const resetLink = `${frontendUrl}/reset-password?token=${token}`;
  
  const subject = 'Password Reset Required for your DocketsHQ account';
  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2>Hello ${name},</h2>
      <p>You have successfully logged in to your DocketsHQ account.</p>
      <p>For security reasons, you are required to reset your password.</p>
      <p>Please reset your password by clicking the link below:</p>
      <p style="margin: 20px 0;">
        <a href="${resetLink}" style="background-color: #2196F3; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">Reset Password</a>
      </p>
      <p style="color: #666; font-size: 14px;">Or copy this link: ${resetLink}</p>
      <p style="color: #d32f2f;">This link will expire in 24 hours.</p>
      <p>If you did not attempt to log in, please contact your administrator immediately.</p>
      <p>Best regards,<br>DocketsHQ Team</p>
    </div>
  `;
  
  const textContent = `
Hello ${name},

You have successfully logged in to your DocketsHQ account.
For security reasons, you are required to reset your password.

Please reset your password by clicking the link below:
${resetLink}

This link will expire in 24 hours.

If you did not attempt to log in, please contact your administrator immediately.

Best regards,
DocketsHQ Team
  `.trim();
  
  return await sendDirectAuthEmail({
    to: email,
    subject,
    html: htmlContent,
    text: textContent,
  });
};

/**
 * Send forgot password email
 * @param {string} email - Recipient email
 * @param {string} name - User's name
 * @param {string} token - Password reset token (plain text)
 * @param {string} frontendUrl - Base URL of frontend application
 * @returns {Promise<Object>} Result object with success status
 */
const sendForgotPasswordEmail = async (email, name, token, frontendUrl = resolveDefaultFrontendUrl()) => {
  const resetLink = `${frontendUrl}/reset-password?token=${token}`;
  
  const subject = 'Reset your DocketsHQ password';
  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2>Hello ${name},</h2>
      <p>We received a request to reset your password for your DocketsHQ account.</p>
      <p>Please reset your password by clicking the link below:</p>
      <p style="margin: 20px 0;">
        <a href="${resetLink}" style="background-color: #2196F3; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">Reset Password</a>
      </p>
      <p style="color: #666; font-size: 14px;">Or copy this link: ${resetLink}</p>
      <p style="color: #d32f2f;">This link will expire in 30 minutes for security reasons.</p>
      <p>If you did not request a password reset, please ignore this email and your password will remain unchanged.</p>
      <p>Best regards,<br>DocketsHQ Team</p>
    </div>
  `;
  
  const textContent = `
Hello ${name},

We received a request to reset your password for your DocketsHQ account.

Please reset your password by clicking the link below:
${resetLink}

This link will expire in 30 minutes for security reasons.

If you did not request a password reset, please ignore this email and your password will remain unchanged.

Best regards,
DocketsHQ Team
  `.trim();
  
  return await sendDirectAuthEmail({
    to: email,
    subject,
    html: htmlContent,
    text: textContent,
  });
};

/**
 * Send test email (for debugging and validation)
 * @param {string} email - Recipient email
 * @returns {Promise<Object>} Result object with success status
 */
const sendTestEmail = async (email) => {
  const isProduction = process.env.NODE_ENV === 'production';
  const fromAddress = resolveMailFrom() || 'Not configured';
  const subject = 'DocketsHQ Email Service Test';
  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2>Email Configuration Test</h2>
      <p>This is a test email from your DocketsHQ application.</p>
      <p>If you received this email, your email service is working correctly!</p>
      <p><strong>Configuration Details:</strong></p>
      <ul>
        <li>Service: ${isProduction ? 'Brevo Transactional Email API' : 'Console (Development Mode)'}</li>
        <li>API Key: ${process.env.BREVO_API_KEY ? 'Configured' : 'Not configured'}</li>
        <li>From Address: ${fromAddress}</li>
      </ul>
      <p>Timestamp: ${new Date().toISOString()}</p>
      <p>Best regards,<br>DocketsHQ Team</p>
    </div>
  `;
  
  const textContent = `
Email Configuration Test

This is a test email from your DocketsHQ application.
If you received this email, your email service is working correctly!

Configuration Details:
- Service: ${isProduction ? 'Brevo Transactional Email API' : 'Console (Development Mode)'}
- API Key: ${process.env.BREVO_API_KEY ? 'Configured' : 'Not configured'}
- From Address: ${fromAddress}

Timestamp: ${new Date().toISOString()}

Best regards,
DocketsHQ Team
  `.trim();
  
  return await sendEmail({
    to: email,
    subject,
    html: htmlContent,
    text: textContent,
  });
};

// ============================================================
// TIER-1 EMAILS (CRITICAL LIFECYCLE EVENTS)
// ============================================================
// These emails are sent ONLY for firm provisioning and system integrity
// Rate-limited to prevent email budget exhaustion (300/day Brevo limit)

// In-memory rate limiting guard
const sentEmailKeys = new Set();

/**
 * Send email once per key (rate limiting)
 * @param {string} key - Unique identifier for this email event
 * @param {Function} fn - Function that sends the email
 * @returns {Promise<Object>} Result object
 */
const sendOnce = async (key, fn) => {
  if (sentEmailKeys.has(key)) {
    log.info(`[EMAIL] Rate limit: Email key "${key}" already sent in this session`);
    return { success: true, rateLimited: true };
  }
  sentEmailKeys.add(key);
  return await fn();
};

/**
 * Send Firm Created SUCCESS email to SuperAdmin
 * Tier-1: Sent once per firm
 * @param {string} superadminEmail - SuperAdmin email
 * @param {Object} data - Firm creation data
 * @returns {Promise<Object>} Result object
 */
const sendFirmCreatedEmail = async (superadminEmail, data, context = null) => {
  const key = `firm-created-${data.firmId}`;
  return await sendOnce(key, async () => {
    const subject = `Firm Created: ${data.firmName}`;
    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2>✅ Firm Created Successfully</h2>
        <p>A new firm has been provisioned in the DocketsHQ system.</p>
        <p><strong>Firm Details:</strong></p>
        <ul>
          <li><strong>Firm ID:</strong> ${data.firmId}</li>
          <li><strong>Firm Name:</strong> ${data.firmName}</li>
          <li><strong>Plan:</strong> ${data.plan ? String(data.plan).toUpperCase() : 'PILOT'}${data.billingStatus ? ` (${data.billingStatus})` : ''}</li>
          <li><strong>Default Client ID:</strong> ${data.defaultClientId}</li>
        </ul>
        <p><strong>Default Admin:</strong></p>
        <ul>
          <li><strong>Admin xID:</strong> ${data.adminXID}</li>
          <li><strong>Admin Email:</strong> ${maskEmail(data.adminEmail)}</li>
          <li><strong>Status:</strong> Invite email sent</li>
        </ul>
        <p>The firm is now operational. The admin will receive credentials via email.</p>
        <p>Timestamp: ${new Date().toISOString()}</p>
        <p>Best regards,<br>DocketsHQ Platform</p>
      </div>
    `;
    
    const textContent = `
✅ Firm Created Successfully

A new firm has been provisioned in the DocketsHQ system.

Firm Details:
- Firm ID: ${data.firmId}
- Firm Name: ${data.firmName}
- Plan: ${data.plan ? String(data.plan).toUpperCase() : 'PILOT'}${data.billingStatus ? ` (${data.billingStatus})` : ''}
- Default Client ID: ${data.defaultClientId}

Default Admin:
- Admin xID: ${data.adminXID}
- Admin Email: ${maskEmail(data.adminEmail)}
- Status: Invite email sent

The firm is now operational. The admin will receive credentials via email.

Timestamp: ${new Date().toISOString()}

Best regards,
DocketsHQ Platform
    `.trim();
    
    return await sendEmail({
      to: superadminEmail,
      subject,
      html: htmlContent,
      text: textContent,
    }, context);
  });
};

/**
 * Send Firm Creation FAILED email to SuperAdmin
 * Tier-1: Sent once per failure
 * @param {string} superadminEmail - SuperAdmin email
 * @param {Object} data - Failure data
 * @returns {Promise<Object>} Result object
 */
const sendFirmCreationFailedEmail = async (superadminEmail, data) => {
  const key = `firm-failed-${data.firmName}-${Date.now()}`;
  return await sendOnce(key, async () => {
    const subject = `🚨 Firm Provisioning Failed`;
    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #d32f2f;">🚨 Firm Provisioning Failed</h2>
        <p>An error occurred while creating a new firm.</p>
        <p><strong>Attempted Firm Name:</strong> ${data.firmName}</p>
        <p><strong>Failure Step:</strong> ${data.failureStep}</p>
        <p><strong>Error Message:</strong></p>
        <pre style="background-color: #f5f5f5; padding: 10px; border-radius: 4px;">${data.errorMessage}</pre>
        <p>The transaction was rolled back. No partial data was created.</p>
        <p><strong>Action Required:</strong> Investigate the error and retry firm creation.</p>
        <p>Timestamp: ${new Date().toISOString()}</p>
        <p>Best regards,<br>DocketsHQ Platform</p>
      </div>
    `;
    
    const textContent = `
🚨 Firm Provisioning Failed

An error occurred while creating a new firm.

Attempted Firm Name: ${data.firmName}
Failure Step: ${data.failureStep}
Error Message: ${data.errorMessage}

The transaction was rolled back. No partial data was created.

Action Required: Investigate the error and retry firm creation.

Timestamp: ${new Date().toISOString()}

Best regards,
DocketsHQ Platform
    `.trim();
    
    return await sendEmail({
      to: superadminEmail,
      subject,
      html: htmlContent,
      text: textContent,
    });
  });
};

/**
 * Send System Integrity Violation email to SuperAdmin
 * Tier-1: Sent once per process start if violations exist
 * @param {string} superadminEmail - SuperAdmin email
 * @param {Object} violations - Integrity violations
 * @returns {Promise<Object>} Result object
 */
const sendSystemIntegrityEmail = async (superadminEmail, violations) => {
  const key = `integrity-${process.pid}`;
  return await sendOnce(key, async () => {
    const subject = `⚠️ System Integrity Warning`;
    
    let violationsHtml = '';
    let violationsText = '';
    
    if (violations.firmsWithoutDefaultClient && violations.firmsWithoutDefaultClient.length > 0) {
      violationsHtml += `<p><strong>Firms without defaultClientId (${violations.firmsWithoutDefaultClient.length}):</strong></p><ul>`;
      violationsText += `\nFirms without defaultClientId (${violations.firmsWithoutDefaultClient.length}):\n`;
      violations.firmsWithoutDefaultClient.forEach(firm => {
        violationsHtml += `<li>${firm.firmId} - ${firm.name}</li>`;
        violationsText += `  - ${firm.firmId} - ${firm.name}\n`;
      });
      violationsHtml += `</ul>`;
    }
    
    if (violations.clientsWithoutFirm && violations.clientsWithoutFirm.length > 0) {
      violationsHtml += `<p><strong>Clients without firmId (${violations.clientsWithoutFirm.length}):</strong></p><ul>`;
      violationsText += `\nClients without firmId (${violations.clientsWithoutFirm.length}):\n`;
      violations.clientsWithoutFirm.forEach(client => {
        violationsHtml += `<li>${client.clientId} - ${client.businessName}</li>`;
        violationsText += `  - ${client.clientId} - ${client.businessName}\n`;
      });
      violationsHtml += `</ul>`;
    }
    
    if (violations.adminsWithoutFirmOrClient && violations.adminsWithoutFirmOrClient.length > 0) {
      violationsHtml += `<p><strong>Admins without firmId/defaultClientId (${violations.adminsWithoutFirmOrClient.length}):</strong></p><ul>`;
      violationsText += `\nAdmins without firmId/defaultClientId (${violations.adminsWithoutFirmOrClient.length}):\n`;
      violations.adminsWithoutFirmOrClient.forEach(admin => {
        violationsHtml += `<li>${admin.xID} - ${admin.name} (missing: ${admin.missing.join(', ')})</li>`;
        violationsText += `  - ${admin.xID} - ${admin.name} (missing: ${admin.missing.join(', ')})\n`;
      });
      violationsHtml += `</ul>`;
    }
    
    if (violations.superAdminsMissingContext && violations.superAdminsMissingContext.length > 0) {
      violationsHtml += `<p><strong>SUPER_ADMIN accounts missing firm/defaultClient (allowed) (${violations.superAdminsMissingContext.length}):</strong></p><ul>`;
      violationsText += `\nSUPER_ADMIN accounts missing firm/defaultClient (allowed) (${violations.superAdminsMissingContext.length}):\n`;
      violations.superAdminsMissingContext.forEach(sa => {
        violationsHtml += `<li>${sa.xID} - ${sa.name} (missing: ${sa.missing.join(', ')})</li>`;
        violationsText += `  - ${sa.xID} - ${sa.name} (missing: ${sa.missing.join(', ')})\n`;
      });
      violationsHtml += `</ul>`;
    }
    
    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #ff9800;">⚠️ System Integrity Warning</h2>
        <p>Data integrity violations detected on system startup:</p>
        ${violationsHtml}
        <p><strong>Impact:</strong> These violations may cause operational issues.</p>
        <p><strong>Action Required:</strong> Run data migration to fix hierarchy.</p>
        <p>The system is still operational but may exhibit unexpected behavior.</p>
        <p>Timestamp: ${new Date().toISOString()}</p>
        <p>Best regards,<br>DocketsHQ Platform</p>
      </div>
    `;
    
    const textContent = `
⚠️ System Integrity Warning

Data integrity violations detected on system startup:
${violationsText}

Impact: These violations may cause operational issues.
Action Required: Run data migration to fix hierarchy.

The system is still operational but may exhibit unexpected behavior.

Timestamp: ${new Date().toISOString()}

Best regards,
DocketsHQ Platform
    `.trim();
    
    return await sendEmail({
      to: superadminEmail,
      subject,
      html: htmlContent,
      text: textContent,
    });
  });
};

/**
 * Send admin password reset email (for ACTIVE admins - SuperAdmin-triggered)
 * Uses unified setup URL: /auth/setup-account?token=...
 * @param {Object} options - Email options
 * @param {string} options.email - Recipient email
 * @param {string} options.name - User's name
 * @param {string} options.token - Password reset token (plain text)
 * @param {string} options.xID - User's xID (for reference)
 * @param {string} options.firmSlug - Firm slug for firm-specific URL
 * @param {string} [options.frontendUrl] - Base URL of frontend application
 * @param {Object} [options.context] - Request context for side-effect queueing
 * @returns {Promise<Object>} Result object with success status.
 * NOTE: Returns { success: false, error } without throwing when firm context is missing.
 */
const sendAdminPasswordResetEmail = async ({
  email,
  name,
  token,
  xID,
  firmSlug = null,
  frontendUrl = resolveDefaultFrontendUrl(),
  context = null,
}) => {
  const normalizedFirmSlug = normalizeFirmSlug(firmSlug);
  if (!normalizedFirmSlug) {
    return {
      success: false,
      error: 'Firm context is required for password reset links.',
    };
  }
  const resetLink = `${frontendUrl}/setup-password?token=${token}`;
  const firmLoginUrl = `${frontendUrl}/${normalizedFirmSlug}/login`;

  const subject = 'Reset your DocketsHQ Admin Account Password';
  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2>Hello ${name},</h2>
      <p>Your DocketsHQ admin account password reset has been requested by your platform administrator.</p>
      <p><strong>Your Employee ID (xID):</strong> ${xID}</p>
      <p>Please reset your password using the link below:</p>
      <p style="margin: 20px 0;">
        <a href="${resetLink}" style="background-color: #2196F3; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">Reset Password</a>
      </p>
      <p style="color: #666; font-size: 14px;">Or copy this link: ${resetLink}</p>
      <div style="margin: 20px 0; padding: 15px; background-color: #f0f9ff; border-left: 4px solid #2196F3; border-radius: 4px;">
        <p style="margin: 0 0 10px 0; font-weight: bold; color: #1976D2;">Your Firm Login URL:</p>
        <p style="margin: 0; word-break: break-all;">
          <a href="${firmLoginUrl}" style="color: #2196F3; text-decoration: none;">${firmLoginUrl}</a>
        </p>
      </div>
      <p style="color: #d32f2f;">⚠️ This link will expire in 24 hours for security reasons.</p>
      <p>If you did not expect this email, please contact your administrator.</p>
      <p>Best regards,<br>DocketsHQ Team</p>
    </div>
  `;

  const textContent = `
Hello ${name},

Your DocketsHQ admin account password reset has been requested by your platform administrator.

Your Employee ID (xID): ${xID}

Please reset your password using the link below:
${resetLink}

Your Firm Login URL:
${firmLoginUrl}

⚠️ This link will expire in 24 hours for security reasons.

If you did not expect this email, please contact your administrator.

Best regards,
DocketsHQ Team
  `.trim();

  return await sendDirectAuthEmail({
    to: email,
    subject,
    html: htmlContent,
    text: textContent,
  });
};


const sendEnterpriseInquiryNotification = async ({
  name,
  contactPerson,
  email,
  firmName,
  numberOfUsers,
  phone,
  requirements,
  message,
  timestamp,
  ipAddress,
  context = null,
}) => {
  const to = process.env.SUPERADMIN_EMAIL;
  if (!to) {
    throw new Error('Cannot send enterprise inquiry notification: SUPERADMIN_EMAIL environment variable is not configured');
  }
  const subject = 'New Enterprise Inquiry - DocketsHQ';
  const resolvedContactPerson = contactPerson || name || 'N/A';
  const resolvedMessage = message || requirements || 'N/A';
  const resolvedTimestamp = timestamp || new Date().toISOString();
  const resolvedIpAddress = ipAddress || 'unknown';

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto;">
      <h2>New Enterprise Inquiry</h2>
      <p><strong>Firm Name:</strong> ${firmName}</p>
      <p><strong>Contact Person:</strong> ${resolvedContactPerson}</p>
      <p><strong>Email:</strong> ${email}</p>
      <p><strong>Phone:</strong> ${phone}</p>
      <p><strong>Message:</strong></p>
      <pre style="white-space: pre-wrap; font-family: inherit; background: #f8fafc; border: 1px solid #e2e8f0; padding: 12px;">${resolvedMessage}</pre>
      <p><strong>Timestamp (ISO):</strong> ${resolvedTimestamp}</p>
      <p><strong>IP Address:</strong> ${resolvedIpAddress}</p>
      ${numberOfUsers ? `<p><strong>Number of Users:</strong> ${numberOfUsers}</p>` : ''}
    </div>
  `;

  const text = `New Enterprise Inquiry

Firm Name: ${firmName}
Contact Person: ${resolvedContactPerson}
Email: ${email}
Phone: ${phone}
Message:
${resolvedMessage}
Timestamp (ISO): ${resolvedTimestamp}
IP Address: ${resolvedIpAddress}
${numberOfUsers ? `Number of Users: ${numberOfUsers}` : ''}

`;

  return sendEmail({ to, subject, html, text }, context);
};

const sendFirmSetupEmail = async ({
  email,
  name,
  firmName,
  workspaceUrl,
  xid,
  authProvider = 'password',
  context = null,
}) => {
  const resolvedXid = String(xid || '').trim();
  const resolvedLoginUrl = String(workspaceUrl || '').trim();
  if (!resolvedXid || !resolvedLoginUrl) {
    throw new Error('Missing required signup credentials for setup email');
  }
  const isGoogle = authProvider === 'google';
  const loginInstruction = isGoogle
    ? 'Use your Google account (or your xID) to sign in to your firm account.'
    : 'Use your xID and password to sign in to your firm account.';
  const subject = 'Your DocketsHQ firm account is ready';
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto;">
      <h2>Welcome to DocketsHQ, ${name}!</h2>
      <p>Your firm account has been created successfully.</p>
      <p><strong>Firm name:</strong> ${firmName}</p>
      <p><strong>User xID:</strong> ${resolvedXid}</p>
      <p><strong>Login URL:</strong> <a href="${resolvedLoginUrl}">${resolvedLoginUrl}</a></p>
      <p>${loginInstruction}</p>
      <p>Best regards,<br/>DocketsHQ Team</p>
    </div>
  `;
  const text = `Welcome to DocketsHQ, ${name}!\n\nYour firm account has been created successfully.\nFirm name: ${firmName}\nUser xID: ${resolvedXid}\nLogin URL: ${resolvedLoginUrl}\n${loginInstruction}\n\nBest regards,\nDocketsHQ Team`;

  return sendDirectAuthEmail({ to: email, subject, html, text });
};

const sendLoginOtpEmail = async ({
  email,
  name,
  otp,
  firmName,
  firmSlug,
  expiryMinutes = 5,
  context = null,
}) => {
  const resolvedOtp = String(otp || '').trim();
  if (!email || !resolvedOtp) {
    throw new Error('Email and OTP are required to send login verification email');
  }

  const greetingName = String(name || '').trim() || 'there';
  const subject = 'Your DocketsHQ Login OTP';
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto;">
      <h2>Hello ${greetingName},</h2>
      <p>Your one-time login code is:</p>
      <p style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #1976D2; margin: 20px 0;">${resolvedOtp}</p>
      <p>This code expires in ${expiryMinutes} minutes.</p>
      <p>If you did not request this login, please ignore this email.</p>
      <p>Best regards,<br/>DocketsHQ Team</p>
    </div>
  `;
  const text = `Hello ${greetingName},\n\nYour one-time login code is:\n\n${resolvedOtp}\n\nThis code expires in ${expiryMinutes} minutes.\n\nIf you did not request this login, please ignore this email.\n\nBest regards,\nDocketsHQ Team`;

  return sendDirectAuthEmail({
    to: email,
    subject,
    html,
    text,
    otp: true,
  });
};

const sendSecurityAuthorizationOtpEmail = async ({
  email,
  name,
  otp,
  actionDescription = 'update Trainee Laptop Shield security settings',
  expiryMinutes = 5,
}) => {
  const resolvedOtp = String(otp || '').trim();
  if (!email || !resolvedOtp) {
    throw new Error('Email and OTP are required to send security authorization email');
  }

  const greetingName = String(name || '').trim() || 'Partner';
  const subject = '[DocketsHQ] Security Verification Code';
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; line-height: 1.6; color: #1e293b;">
      <h2 style="color: #0f172a;">Hello ${greetingName},</h2>
      <p>A request was made to <strong>${actionDescription}</strong> for your firm.</p>
      <p>Your one-time authorization code is:</p>
      <p style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #2563eb; margin: 20px 0;">${resolvedOtp}</p>
      <p>This code expires in ${expiryMinutes} minutes.</p>
      <p>If you did not initiate this change, please check your firm security settings immediately.</p>
      <p style="margin-top: 24px; color: #64748b;">Warm regards,<br/>DocketsHQ Security</p>
    </div>
  `;
  const text = `Hello ${greetingName},\n\nA request was made to ${actionDescription} for your firm.\n\nYour one-time authorization code is:\n\n${resolvedOtp}\n\nThis code expires in ${expiryMinutes} minutes.\n\nIf you did not initiate this change, please check your firm security settings immediately.\n\nWarm regards,\nDocketsHQ Security`;

  return sendDirectAuthEmail({
    to: email,
    subject,
    html,
    text,
    otp: true,
  });
};

const sendForgotPasswordOtpEmail = async ({
  email,
  name,
  otp,
  firmName,
  firmSlug,
  expiryMinutes = 10,
  context = null,
}) => {
  const resolvedOtp = String(otp || '').trim();
  if (!email || !resolvedOtp) {
    throw new Error('Email and OTP are required to send forgot-password verification email');
  }

  const greetingName = String(name || '').trim() || 'there';
  const resolvedFirmName = String(firmName || '').trim();
  const resolvedFirmSlug = String(firmSlug || '').trim();
  const firmContextLine = resolvedFirmName || resolvedFirmSlug
    ? `<p><strong>Firm:</strong> ${resolvedFirmName || resolvedFirmSlug}${resolvedFirmSlug ? ` (${resolvedFirmSlug})` : ''}</p>`
    : '';
  const firmContextText = resolvedFirmName || resolvedFirmSlug
    ? `Firm: ${resolvedFirmName || resolvedFirmSlug}${resolvedFirmSlug ? ` (${resolvedFirmSlug})` : ''}\n\n`
    : '';
  const subject = 'Your DocketsHQ password reset OTP';
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto;">
      <h2>Hello ${greetingName},</h2>
      <p>We received a forgot-password request for your DocketsHQ account.</p>
      <p>Your one-time password reset code is:</p>
      <p style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #1976D2; margin: 20px 0;">${resolvedOtp}</p>
      <p>This password reset OTP expires in ${expiryMinutes} minutes.</p>
      ${firmContextLine}
      <p>If you did not request a password reset, please ignore this email.</p>
      <p>Best regards,<br/>DocketsHQ Team</p>
    </div>
  `;
  const text = `Hello ${greetingName},\n\nWe received a forgot-password request for your DocketsHQ account.\n\nYour one-time password reset code is:\n\n${resolvedOtp}\n\nThis password reset OTP expires in ${expiryMinutes} minutes.\n\n${firmContextText}If you did not request a password reset, please ignore this email.\n\nBest regards,\nDocketsHQ Team`;

  return sendDirectAuthEmail({
    to: email,
    subject,
    html,
    text,
    otp: true,
  });
};

const sendSignupOtpEmail = async ({
  email,
  name,
  otp,
  expiryMinutes = 10,
  isResend = false,
}) => {
  const resolvedOtp = String(otp || '').trim();
  if (!email || !resolvedOtp) {
    throw new Error('Email and OTP are required to send signup verification email');
  }

  const greetingName = String(name || '').trim() || 'there';
  const subject = isResend
    ? 'DocketsHQ Signup – Your New Verification Code'
    : 'DocketsHQ Signup – Verify Your Email';
  const introLine = isResend
    ? 'Your new verification code is:'
    : 'Your verification code is:';
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2>Hello ${greetingName},</h2>
      <p>${introLine}</p>
      <p style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #1976D2; margin: 20px 0;">${resolvedOtp}</p>
      <p>This code expires in ${expiryMinutes} minutes.</p>
      <p>If you did not request this, please ignore this email.</p>
      <p>Best regards,<br>DocketsHQ Team</p>
    </div>
  `;
  const text = `Hello ${greetingName},\n\n${introLine}\n\n${resolvedOtp}\n\nThis code expires in ${expiryMinutes} minutes.\n\nBest regards,\nDocketsHQ Team`;

  return sendDirectAuthEmail({
    to: email,
    subject,
    html,
    text,
    otp: true,
  });
};

module.exports = {
  sendEmail,
  sendEmailNow,
  sendTransactionalEmail,
  generateSecureToken,
  hashToken,
  sendPasswordSetupEmail,
  sendPasswordSetupReminderEmail,
  sendPasswordResetEmail,
  sendForgotPasswordEmail,
  sendAdminPasswordResetEmail,
  sendFirmSetupEmail,
  sendLoginOtpEmail,
  sendSecurityAuthorizationOtpEmail,
  sendForgotPasswordOtpEmail,
  sendSignupOtpEmail,
  sendEnterpriseInquiryNotification,
  sendTestEmail,
  maskEmail,
  parseSender,
  // Tier-1 emails
  sendFirmCreatedEmail,
  sendFirmCreationFailedEmail,
  sendSystemIntegrityEmail,
  // Daily Email Budget Circuit Breaker
  getDailyEmailBudgetStatus,
  checkAndIncrementEmailBudget,
  rollbackEmailBudget,
};
