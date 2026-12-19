const crypto = require('crypto');
const Firm = require('../models/Firm.model');
const User = require('../models/User.model');
const Client = require('../models/Client.model');
const SubscriptionOrder = require('../models/SubscriptionOrder.model');
const { SUBSCRIPTION_PLANS, PAYMENT_GATEWAY_CONFIG, PIONEER_COHORT_CONFIG, isFirmUnlimitedPilot } = require('../constants/subscriptionPlans');
const log = require('../utils/log');

/**
 * Generate a cryptographically random, human-friendly order identifier.
 * Format: ORD-YYYYMMDD-<8 hex chars>
 */
const generateOrderId = () => {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomSuffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `ORD-${dateStr}-${randomSuffix}`;
};

/**
 * Construct an NPCI-compliant UPI Intent URI.
 * Spec: upi://pay?pa=<vpa>&pn=<name>&am=<amount>&cu=INR&tr=<ref>&tn=<note>
 */
const buildUpiUri = ({ vpa, name, amount, orderId, planName }) => {
  const params = new URLSearchParams({
    pa: vpa,
    pn: name,
    am: Number(amount).toFixed(2),
    cu: 'INR',
    tr: orderId,
    tn: `Docketra ${planName} Plan (${orderId})`,
  });
  return `upi://pay?${params.toString()}`;
};

/**
 * Fetch current subscription status, usage stats, and available plans for a firm.
 */
const getCurrentSubscription = async ({ firmId }) => {
  const firm = await Firm.findById(firmId).lean();
  if (!firm) {
    throw new Error('Firm not found');
  }

  const [activeUsersCount, activeClientsCount, recentOrders] = await Promise.all([
    User.countDocuments({ firmId, status: { $in: ['active', 'invited'] } }),
    Client.countDocuments({ firmId, status: 'active' }),
    SubscriptionOrder.find({ firmId }).sort({ createdAt: -1 }).limit(5).lean(),
  ]);

  const isPioneer = isFirmUnlimitedPilot(firm);
  const currentPlanKey = String(firm.plan || 'pilot').toLowerCase();
  const currentPlanConfig = SUBSCRIPTION_PLANS[currentPlanKey] || {
    id: currentPlanKey,
    name: isPioneer ? PIONEER_COHORT_CONFIG.tierName : (currentPlanKey === 'pilot' ? 'Free Pilot' : currentPlanKey.toUpperCase()),
    maxUsers: isPioneer ? null : (firm.maxUsers || 2),
    maxClients: isPioneer ? null : 5,
  };

  const resolvedMaxUsers = isPioneer ? null : (firm.maxUsers || currentPlanConfig.maxUsers || 2);

  return {
    firm: {
      firmId: firm.firmId,
      firmSlug: firm.firmSlug,
      name: firm.name,
      plan: currentPlanKey,
      planName: isPioneer ? PIONEER_COHORT_CONFIG.tierName : currentPlanConfig.name,
      isPioneerCohort: isPioneer,
      maxUsers: resolvedMaxUsers,
      maxClients: isPioneer ? null : (currentPlanConfig.maxClients || null),
      subscriptionStatus: firm.subscriptionStatus || 'active',
      billingStatus: firm.billingStatus || 'active',
    },
    usage: {
      activeUsers: activeUsersCount,
      activeClients: activeClientsCount,
      userCapacityPercent: resolvedMaxUsers ? Math.min(100, Math.round((activeUsersCount / resolvedMaxUsers) * 100)) : 0,
    },
    availablePlans: SUBSCRIPTION_PLANS,
    gateway: {
      payeeVpa: PAYMENT_GATEWAY_CONFIG.defaultUpiVpa,
      payeeName: PAYMENT_GATEWAY_CONFIG.defaultPayeeName,
    },
    recentOrders,
  };
};

/**
 * Create a new subscription order with a dynamic UPI QR intent payload.
 */
const createSubscriptionOrder = async ({ firmId, userId, plan, billingCycle }) => {
  const planConfig = SUBSCRIPTION_PLANS[plan];
  if (!planConfig) {
    throw new Error(`Invalid plan: ${plan}. Allowed plans: ${Object.keys(SUBSCRIPTION_PLANS).join(', ')}`);
  }

  const cycle = String(billingCycle).toLowerCase();
  if (!['monthly', 'annual'].includes(cycle)) {
    throw new Error('Invalid billingCycle. Must be "monthly" or "annual".');
  }

  const amount = planConfig.pricing[cycle];
  if (!amount || amount <= 0) {
    throw new Error(`Pricing not configured for plan ${plan} (${cycle})`);
  }

  const orderId = generateOrderId();
  const payeeVpa = PAYMENT_GATEWAY_CONFIG.defaultUpiVpa;
  const payeeName = PAYMENT_GATEWAY_CONFIG.defaultPayeeName;

  const upiUri = buildUpiUri({
    vpa: payeeVpa,
    name: payeeName,
    amount,
    orderId,
    planName: planConfig.name,
  });

  const expiresAt = new Date(Date.now() + PAYMENT_GATEWAY_CONFIG.orderExpiryMinutes * 60 * 1000);

  const order = await SubscriptionOrder.create({
    orderId,
    firmId,
    userId,
    plan,
    billingCycle: cycle,
    amount,
    currency: 'INR',
    payeeVpa,
    payeeName,
    upiUri,
    status: 'PENDING',
    expiresAt,
    metadata: {
      planName: planConfig.name,
      maxUsers: planConfig.maxUsers,
      maxClients: planConfig.maxClients,
    },
  });

  log.info('[SUBSCRIPTION_ORDER_CREATED]', {
    orderId,
    firmId: String(firmId),
    plan,
    cycle,
    amount,
  });

  return {
    orderId: order.orderId,
    plan: order.plan,
    planName: planConfig.name,
    billingCycle: order.billingCycle,
    amount: order.amount,
    currency: order.currency,
    payeeVpa: order.payeeVpa,
    payeeName: order.payeeName,
    upiUri: order.upiUri,
    status: order.status,
    expiresAt: order.expiresAt,
    timeRemainingSeconds: Math.max(0, Math.floor((order.expiresAt.getTime() - Date.now()) / 1000)),
  };
};

/**
 * Fetch status of an existing order.
 */
const getOrderStatus = async ({ orderId, firmId }) => {
  const order = await SubscriptionOrder.findOne({ orderId, firmId });
  if (!order) {
    throw new Error('Order not found');
  }

  // Auto-expire if past expiry
  if (order.status === 'PENDING' && new Date() > order.expiresAt) {
    order.status = 'EXPIRED';
    await order.save();
  }

  return {
    orderId: order.orderId,
    plan: order.plan,
    billingCycle: order.billingCycle,
    amount: order.amount,
    currency: order.currency,
    payeeVpa: order.payeeVpa,
    payeeName: order.payeeName,
    upiUri: order.upiUri,
    status: order.status,
    utr: order.utr,
    paidAt: order.paidAt,
    expiresAt: order.expiresAt,
    timeRemainingSeconds: Math.max(0, Math.floor((order.expiresAt.getTime() - Date.now()) / 1000)),
  };
};

const normalizeUtr = (utr) => String(utr || '').trim().toUpperCase();

/**
 * Verify HMAC-SHA256 webhook signature (fail-closed) using constant-time comparison.
 */
const verifyWebhookSignature = ({ rawBody, signatureHeader, secret }) => {
  const webhookSecret = secret || process.env.SUBSCRIPTION_WEBHOOK_SECRET;
  if (!webhookSecret) {
    log.warn('[SUBSCRIPTION_WEBHOOK_SIGNATURE_FAILED_NO_SECRET]');
    return false;
  }
  if (!signatureHeader || typeof signatureHeader !== 'string' || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const providedHex = signatureHeader.slice(7).trim();
  if (!/^[a-fA-F0-9]{64}$/.test(providedHex)) {
    return false;
  }
  const bodyBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? {}), 'utf8');
  const expectedHex = crypto.createHmac('sha256', webhookSecret).update(bodyBuffer).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(providedHex, 'hex'), Buffer.from(expectedHex, 'hex'));
};

/**
 * Record a customer-submitted UTR for verification without self-activating paid plans.
 */
const verifyUtrAndActivate = async ({ orderId, firmId, utr, userId }) => {
  const cleanedUtr = normalizeUtr(utr);

  if (!/^[A-Z0-9]{8,24}$/.test(cleanedUtr)) {
    throw new Error('Invalid UTR format. Please enter the valid 12-digit UPI reference number shown in your UPI app.');
  }

  const order = await SubscriptionOrder.findOne({ orderId, firmId });
  if (!order) {
    throw new Error('Order not found');
  }

  if (order.status === 'COMPLETED') {
    return {
      success: true,
      activated: true,
      message: 'Order has already been confirmed and completed.',
      order: {
        orderId: order.orderId,
        status: order.status,
        plan: order.plan,
        utr: order.utr,
      },
    };
  }

  if (order.status === 'EXPIRED' || (order.status === 'PENDING' && order.expiresAt && new Date() > order.expiresAt)) {
    if (order.status === 'PENDING') {
      order.status = 'EXPIRED';
      await order.save();
    }
    throw new Error('This payment session has expired. Please initiate a new order.');
  }

  const planConfig = SUBSCRIPTION_PLANS[order.plan];
  if (!planConfig) {
    throw new Error(`Plan configuration not found for: ${order.plan}`);
  }

  if (order.status === 'VERIFYING' && order.utr === cleanedUtr) {
    return {
      success: true,
      activated: false,
      message: 'UTR is already submitted and awaiting payment confirmation.',
      order: {
        orderId: order.orderId,
        status: order.status,
        plan: order.plan,
        planName: planConfig.name,
        utr: order.utr,
        amount: order.amount,
      },
    };
  }

  const existingWithUtr = await SubscriptionOrder.findOne({
    utr: cleanedUtr,
    status: { $in: ['VERIFYING', 'COMPLETED'] },
    orderId: { $ne: orderId },
  });

  if (existingWithUtr) {
    throw new Error('This UTR reference has already been claimed for another order.');
  }

  const updateFields = {
    status: 'VERIFYING',
    utr: cleanedUtr,
    verifiedVia: 'UTR_SUBMISSION',
    'metadata.utrSubmittedAt': new Date(),
  };
  if (userId) {
    updateFields['metadata.utrSubmittedByUserId'] = String(userId);
  }

  let updatedOrder;
  try {
    updatedOrder = await SubscriptionOrder.findOneAndUpdate(
      { orderId, firmId, status: { $in: ['PENDING', 'VERIFYING'] } },
      { $set: updateFields },
      { new: true }
    );
  } catch (err) {
    if (err && err.code === 11000) {
      throw new Error('This UTR reference has already been claimed for another order.');
    }
    throw err;
  }

  if (!updatedOrder) {
    throw new Error('Order cannot be updated in its current state.');
  }

  log.info('[SUBSCRIPTION_UTR_SUBMITTED]', {
    firmId: String(firmId),
    orderId: updatedOrder.orderId,
    plan: updatedOrder.plan,
    utr: cleanedUtr,
  });

  return {
    success: true,
    activated: false,
    message: `UTR submitted for ${planConfig.name}. Your plan will activate once payment is confirmed.`,
    order: {
      orderId: updatedOrder.orderId,
      status: updatedOrder.status,
      plan: updatedOrder.plan,
      planName: planConfig.name,
      utr: updatedOrder.utr,
      amount: updatedOrder.amount,
    },
  };
};

/**
 * Automated Webhook handler (for signed YouPI-PG / Banking Observer callbacks).
 */
const handleGatewayWebhook = async ({ orderId, utr, amount }) => {
  const order = await SubscriptionOrder.findOne({ orderId });
  if (!order) {
    throw new Error(`Order ${orderId} not found`);
  }

  if (order.status === 'COMPLETED') {
    return { success: true, message: 'Already processed' };
  }

  if (order.status === 'FAILED') {
    throw new Error(`Order ${orderId} is marked failed and cannot be activated by webhook`);
  }

  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount !== Number(order.amount)) {
    throw new Error(`Payment amount mismatch: expected ${order.amount}, received ${amount}`);
  }

  const planConfig = SUBSCRIPTION_PLANS[order.plan];
  if (!planConfig) {
    throw new Error(`Plan configuration not found for: ${order.plan}`);
  }

  const cleanedUtr = utr ? normalizeUtr(utr) : null;
  if (cleanedUtr && !/^[A-Z0-9]{8,24}$/.test(cleanedUtr)) {
    throw new Error('Invalid UTR format in webhook payload');
  }

  const previousStatus = order.status;
  const previousUtr = order.utr || null;
  const previousVerifiedVia = order.verifiedVia || null;
  const nextUtr = cleanedUtr || previousUtr || null;

  let claimedOrder;
  try {
    claimedOrder = await SubscriptionOrder.findOneAndUpdate(
      { orderId, status: { $in: ['PENDING', 'VERIFYING'] } },
      {
        $set: {
          status: 'COMPLETED',
          utr: nextUtr,
          paidAt: new Date(),
          verifiedVia: 'YOUPI_WEBHOOK',
        },
      },
      { new: true }
    );
  } catch (err) {
    if (err && err.code === 11000) {
      throw new Error('This UTR reference has already been claimed for another order.');
    }
    throw err;
  }

  if (!claimedOrder) {
    const latest = await SubscriptionOrder.findOne({ orderId }).lean();
    if (latest?.status === 'COMPLETED') {
      return { success: true, message: 'Already processed' };
    }
    throw new Error(`Order ${orderId} cannot be completed from status ${latest?.status || 'unknown'}`);
  }

  const firm = await Firm.findById(claimedOrder.firmId);
  if (!firm) {
    await SubscriptionOrder.findOneAndUpdate(
      { orderId },
      { $set: { status: previousStatus, utr: previousUtr, paidAt: null, verifiedVia: previousVerifiedVia } }
    );
    throw new Error('Firm not found for order');
  }

  try {
    firm.plan = claimedOrder.plan;
    firm.maxUsers = planConfig.maxUsers || firm.maxUsers;
    firm.subscriptionStatus = 'active';
    firm.billingStatus = 'active';
    await firm.save();
  } catch (err) {
    await SubscriptionOrder.findOneAndUpdate(
      { orderId },
      { $set: { status: previousStatus, utr: previousUtr, paidAt: null, verifiedVia: previousVerifiedVia } }
    );
    throw err;
  }

  log.info('[SUBSCRIPTION_WEBHOOK_ACTIVATED]', {
    orderId: claimedOrder.orderId,
    firmId: String(firm._id),
    plan: claimedOrder.plan,
  });

  return { success: true, orderId: claimedOrder.orderId, status: claimedOrder.status };
};

/**
 * Generate a formal tax/payment receipt invoice for a completed or valid subscription order.
 */
const generateSubscriptionInvoice = async ({ orderId, firmId }) => {
  const query = { orderId };
  if (firmId) {
    query.firmId = firmId;
  }
  const order = await SubscriptionOrder.findOne(query).lean();
  if (!order) {
    throw new Error('Order not found');
  }

  const firm = await Firm.findById(order.firmId).lean();
  const planConfig = SUBSCRIPTION_PLANS[order.plan] || {
    id: order.plan,
    name: order.plan.toUpperCase(),
    maxUsers: 5,
    maxClients: 50,
  };

  const invoiceNumber = `INV-${order.orderId.replace(/^ORD-/, '')}`;
  const issueDate = order.paidAt || order.createdAt;

  return {
    invoiceNumber,
    orderId: order.orderId,
    status: order.status === 'COMPLETED' ? 'PAID' : order.status,
    issuedAt: issueDate,
    paidAt: order.paidAt || null,
    seller: {
      name: 'Docketra Technologies',
      merchantName: PAYMENT_GATEWAY_CONFIG.defaultPayeeName,
      vpa: PAYMENT_GATEWAY_CONFIG.defaultUpiVpa,
      mcc: PAYMENT_GATEWAY_CONFIG.merchantCategoryCode,
      currency: 'INR',
      email: 'billing@docketra.com',
      support: 'support@docketra.com',
    },
    buyer: {
      firmId: firm?._id || order.firmId,
      firmName: firm?.name || 'Practicing Professional Firm',
      firmSlug: firm?.firmSlug || 'firm',
      planAssigned: firm?.plan || order.plan,
    },
    lineItems: [
      {
        description: `Docketra ${planConfig.name} (${order.billingCycle === 'annual' ? '12 Months' : '1 Month'})`,
        details: `${planConfig.maxUsers || 5} Team Seats, ${planConfig.maxClients ? planConfig.maxClients + ' Clients' : 'Unlimited Clients'}, Unlimited Dockets, Google Drive BYOS`,
        cycle: order.billingCycle,
        amount: order.amount,
      },
    ],
    totalAmount: order.amount,
    currency: 'INR',
    paymentDetails: {
      gateway: 'Zero-Fee Direct UPI (NPCI)',
      payeeVpa: PAYMENT_GATEWAY_CONFIG.defaultUpiVpa,
      utr: order.utr || null,
      orderExpiresAt: order.expiresAt,
    },
  };
};

module.exports = {
  getCurrentSubscription,
  createSubscriptionOrder,
  getOrderStatus,
  verifyUtrAndActivate,
  verifyWebhookSignature,
  handleGatewayWebhook,
  generateSubscriptionInvoice,
};

