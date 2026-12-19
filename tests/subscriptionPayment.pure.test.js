#!/usr/bin/env node
const assert = require('assert');
const crypto = require('crypto');
const { SUBSCRIPTION_PLANS, PAYMENT_GATEWAY_CONFIG } = require('../src/constants/subscriptionPlans');

console.log('Running subscriptionPayment.pure.test.js...');

// 1. Validate pricing configurations match founder-pricing and Pricing.jsx
assert.strictEqual(SUBSCRIPTION_PLANS.starter.pricing.annual, 12990, 'Starter annual must be 12990');
assert.strictEqual(SUBSCRIPTION_PLANS.starter.pricing.monthly, 1999, 'Starter monthly must be 1999');
assert.strictEqual(SUBSCRIPTION_PLANS.starter.maxUsers, 5, 'Starter maxUsers must be 5');

assert.strictEqual(SUBSCRIPTION_PLANS.growth.pricing.annual, 21990, 'Growth annual must be 21990');
assert.strictEqual(SUBSCRIPTION_PLANS.growth.pricing.monthly, 2499, 'Growth monthly must be 2499');
assert.strictEqual(SUBSCRIPTION_PLANS.growth.maxUsers, 12, 'Growth maxUsers must be 12');

assert.strictEqual(SUBSCRIPTION_PLANS.pro.pricing.annual, 59990, 'Pro annual must be 59990');
assert.strictEqual(SUBSCRIPTION_PLANS.pro.pricing.monthly, 5999, 'Pro monthly must be 5999');
assert.strictEqual(SUBSCRIPTION_PLANS.pro.maxUsers, 25, 'Pro maxUsers must be 25');

assert.strictEqual(PAYMENT_GATEWAY_CONFIG.defaultUpiVpa, 'sarveshgupte@oksbi', 'Default VPA must match');
assert.strictEqual(PAYMENT_GATEWAY_CONFIG.defaultPayeeName, 'Sarvesh Anand Gupte', 'Default Payee must match');

// 2. Validate Mocked Service Workflow
const Module = require('module');
const originalLoad = Module._load;

const mockOrders = new Map();
let mockFirm = {
  _id: '507f1f77bcf86cd799439011',
  firmId: 'FIRM001',
  firmSlug: 'acme-cs',
  name: 'Acme CS & Associates',
  plan: 'pilot',
  maxUsers: 2,
  subscriptionStatus: 'trial',
  billingStatus: 'pending',
  save: async function () { return this; },
};

Module._load = function (request, parent, isMain) {
  if (request === '../models/Firm.model') {
    return {
      findById: (id) => ({
        lean: async () => mockFirm,
        then: (resolve) => Promise.resolve(resolve(mockFirm)),
      }),
    };
  }
  if (request === '../models/User.model') {
    return {
      countDocuments: async () => 2,
    };
  }
  if (request === '../models/Client.model') {
    return {
      countDocuments: async () => 4,
    };
  }
  if (request === '../models/SubscriptionOrder.model') {
    return {
      create: async (data) => {
        const doc = {
          ...data,
          _id: '507f1f77bcf86cd799439099',
          save: async function () { return this; },
        };
        mockOrders.set(data.orderId, doc);
        return doc;
      },
      findOne: (query) => {
        let result = null;
        if (query.utr && query.status) {
          const allowedStatuses = Array.isArray(query.status?.$in)
            ? query.status.$in
            : [query.status];
          for (const ord of mockOrders.values()) {
            if (
              ord.utr === query.utr
              && allowedStatuses.includes(ord.status)
              && ord.orderId !== query.orderId?.$ne
            ) {
              result = ord;
              break;
            }
          }
        } else {
          const candidate = mockOrders.get(query.orderId) || null;
          if (candidate && (!query.firmId || String(candidate.firmId) === String(query.firmId))) {
            result = candidate;
          }
        }
        return {
          lean: async () => result,
          then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
        };
      },
      findOneAndUpdate: async (filter, update) => {
        const candidate = mockOrders.get(filter.orderId);
        if (!candidate) return null;
        if (filter.firmId && String(candidate.firmId) !== String(filter.firmId)) return null;
        if (filter.status) {
          const allowedStatuses = Array.isArray(filter.status?.$in)
            ? filter.status.$in
            : [filter.status];
          if (!allowedStatuses.includes(candidate.status)) return null;
        }
        const nextSet = update?.$set || {};
        if (nextSet.utr && ['VERIFYING', 'COMPLETED'].includes(nextSet.status)) {
          for (const ord of mockOrders.values()) {
            if (
              ord.orderId !== candidate.orderId
              && ord.utr === nextSet.utr
              && ['VERIFYING', 'COMPLETED'].includes(ord.status)
            ) {
              const dupErr = new Error('Duplicate key');
              dupErr.code = 11000;
              throw dupErr;
            }
          }
        }
        Object.entries(nextSet).forEach(([key, val]) => {
          if (key.startsWith('metadata.')) {
            candidate.metadata = candidate.metadata || {};
            candidate.metadata[key.slice('metadata.'.length)] = val;
          } else {
            candidate[key] = val;
          }
        });
        return candidate;
      },
      find: () => ({
        sort: () => ({
          limit: () => ({
            lean: async () => Array.from(mockOrders.values()),
          }),
        }),
      }),
    };
  }
  return originalLoad(request, parent, isMain);
};

const subscriptionService = require('../src/services/subscriptionPayment.service');

(async () => {
  // Test A: Get current overview
  const overview = await subscriptionService.getCurrentSubscription({ firmId: mockFirm._id });
  assert.strictEqual(overview.firm.plan, 'pilot');
  assert.strictEqual(overview.usage.activeUsers, 2);
  assert.strictEqual(overview.gateway.payeeVpa, 'sarveshgupte@oksbi');

  // Test B: Create order for Starter Annual (Pioneer rate ₹12,990)
  const order = await subscriptionService.createSubscriptionOrder({
    firmId: mockFirm._id,
    userId: '507f1f77bcf86cd799439022',
    plan: 'starter',
    billingCycle: 'annual',
  });

  assert.strictEqual(order.amount, 12990);
  assert.strictEqual(order.plan, 'starter');
  assert.strictEqual(order.status, 'PENDING');
  assert.ok(order.upiUri.includes('sarveshgupte%40oksbi') || order.upiUri.includes('sarveshgupte@oksbi'));
  assert.ok(order.upiUri.includes('12990.00'));

  // Test C: Verify order status
  const fetched = await subscriptionService.getOrderStatus({ orderId: order.orderId, firmId: mockFirm._id });
  assert.strictEqual(fetched.status, 'PENDING');
  assert.strictEqual(fetched.amount, 12990);

  // Test D: Invalid UTR rejected
  await assert.rejects(
    async () => {
      await subscriptionService.verifyUtrAndActivate({
        orderId: order.orderId,
        firmId: mockFirm._id,
        utr: '123', // too short
      });
    },
    /Invalid UTR format/
  );

  // Test D2: Cross-firm order lookup/UTR submission is rejected
  await assert.rejects(
    async () => {
      await subscriptionService.verifyUtrAndActivate({
        orderId: order.orderId,
        firmId: '507f1f77bcf86cd799439999',
        utr: '428819283741',
      });
    },
    /Order not found/
  );

  // Test E: Valid 12-digit UTR records VERIFYING without self-activating the plan
  const submission = await subscriptionService.verifyUtrAndActivate({
    orderId: order.orderId,
    firmId: mockFirm._id,
    utr: '428819283741',
  });

  assert.strictEqual(submission.success, true);
  assert.strictEqual(submission.activated, false);
  assert.strictEqual(submission.order.status, 'VERIFYING');
  assert.strictEqual(mockFirm.plan, 'pilot', 'UTR submission must NOT self-activate paid plan');
  assert.strictEqual(mockFirm.maxUsers, 2);

  // Test E2: Re-submitting the same UTR on the same order is idempotent
  const resubmission = await subscriptionService.verifyUtrAndActivate({
    orderId: order.orderId,
    firmId: mockFirm._id,
    utr: '428819283741',
  });
  assert.strictEqual(resubmission.success, true);
  assert.strictEqual(resubmission.activated, false);
  assert.strictEqual(resubmission.order.status, 'VERIFYING');

  // Test F: Duplicate UTR on another order is rejected while VERIFYING
  const order2 = await subscriptionService.createSubscriptionOrder({
    firmId: mockFirm._id,
    userId: '507f1f77bcf86cd799439022',
    plan: 'growth',
    billingCycle: 'annual',
  });

  await assert.rejects(
    async () => {
      await subscriptionService.verifyUtrAndActivate({
        orderId: order2.orderId,
        firmId: mockFirm._id,
        utr: '428819283741', // already claimed by order1
      });
    },
    /already been claimed/
  );

  // Test F2: Webhook signature verification fails closed and accepts exact HMAC-SHA256
  const webhookSecret = 'test-subscription-webhook-secret';
  const rawPayload = Buffer.from(JSON.stringify({ orderId: order.orderId, amount: 12990, utr: '428819283741' }));
  const validSig = 'sha256=' + crypto.createHmac('sha256', webhookSecret).update(rawPayload).digest('hex');
  assert.strictEqual(subscriptionService.verifyWebhookSignature({ rawBody: rawPayload, signatureHeader: validSig, secret: webhookSecret }), true);
  assert.strictEqual(subscriptionService.verifyWebhookSignature({ rawBody: rawPayload, signatureHeader: undefined, secret: webhookSecret }), false);
  assert.strictEqual(subscriptionService.verifyWebhookSignature({ rawBody: rawPayload, signatureHeader: 'sha256=' + '0'.repeat(64), secret: webhookSecret }), false);
  assert.strictEqual(subscriptionService.verifyWebhookSignature({ rawBody: rawPayload, signatureHeader: validSig, secret: '' }), false);

  // Test F3: Webhook rejects missing, zero, and underpaid amount
  for (const badAmount of [undefined, 0, 12989, 50000]) {
    await assert.rejects(
      async () => {
        await subscriptionService.handleGatewayWebhook({
          orderId: order.orderId,
          utr: '428819283741',
          amount: badAmount,
        });
      },
      /Payment amount mismatch/
    );
  }
  assert.strictEqual(mockFirm.plan, 'pilot');

  // Test F4: Valid signed webhook payload with exact amount activates Starter plan & 5 seats
  const webhookResult = await subscriptionService.handleGatewayWebhook({
    orderId: order.orderId,
    utr: '428819283741',
    amount: 12990,
  });
  assert.strictEqual(webhookResult.success, true);
  assert.strictEqual(webhookResult.status, 'COMPLETED');
  assert.strictEqual(mockFirm.plan, 'starter');
  assert.strictEqual(mockFirm.maxUsers, 5);
  assert.strictEqual(mockFirm.subscriptionStatus, 'active');

  // Test F5: Duplicate webhook call is idempotent
  const duplicateWebhook = await subscriptionService.handleGatewayWebhook({
    orderId: order.orderId,
    utr: '428819283741',
    amount: 12990,
  });
  assert.strictEqual(duplicateWebhook.success, true);
  assert.strictEqual(duplicateWebhook.message, 'Already processed');

  // Test F6: If firm.save() fails during webhook, order status rolls back
  const originalSave = mockFirm.save;
  mockFirm.save = async () => { throw new Error('DB write error'); };
  await assert.rejects(
    async () => {
      await subscriptionService.handleGatewayWebhook({
        orderId: order2.orderId,
        amount: 21990,
      });
    },
    /DB write error/
  );
  mockFirm.save = originalSave;
  assert.strictEqual(mockOrders.get(order2.orderId).status, 'PENDING');
  assert.strictEqual(mockOrders.get(order2.orderId).utr, null);

  // Test F7: Controller rejects unsigned webhook with 401
  const prevSecret = process.env.SUBSCRIPTION_WEBHOOK_SECRET;
  process.env.SUBSCRIPTION_WEBHOOK_SECRET = webhookSecret;
  const { webhook: webhookHandler } = require('../src/controllers/subscription.controller');
  let statusCode = null;
  let jsonBody = null;
  const mockRes = {
    status: (code) => { statusCode = code; return mockRes; },
    json: (body) => { jsonBody = body; return mockRes; },
  };
  await webhookHandler({ headers: {}, rawBody: rawPayload, body: { orderId: order2.orderId, amount: 21990 } }, mockRes);
  assert.strictEqual(statusCode, 401);
  assert.strictEqual(jsonBody.success, false);
  if (prevSecret === undefined) delete process.env.SUBSCRIPTION_WEBHOOK_SECRET;
  else process.env.SUBSCRIPTION_WEBHOOK_SECRET = prevSecret;

  // Test G: Generate subscription invoice for completed order
  const invoice = await subscriptionService.generateSubscriptionInvoice({
    orderId: order.orderId,
    firmId: mockFirm._id,
  });
  assert.strictEqual(invoice.status, 'PAID');
  assert.strictEqual(invoice.totalAmount, 12990);
  assert.strictEqual(invoice.seller.vpa, 'sarveshgupte@oksbi');
  assert.strictEqual(invoice.paymentDetails.utr, '428819283741');
  assert.ok(invoice.invoiceNumber.startsWith('INV-'));

  console.log('✓ All subscription pure tests passed successfully!');
  process.exit(0);
})().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
