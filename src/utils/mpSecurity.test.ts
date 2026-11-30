import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  verifyMercadoPagoWebhookSignature,
  buildWebhookUrl,
  isPublicNotificationUrl,
  resolveIdempotencyKey,
  mapMpStatusToOrderStatus,
  computeAuthoritativeAmount,
  computeAuthoritativePricing
} from './mpSecurity';
import { calculateTicketPricing } from './raffle';

test('verifyMercadoPagoWebhookSignature validates authentic HMAC-SHA256 x-signature header', () => {
  const secret = 'test-webhook-secret-key-123';
  const dataId = '1234567890';
  const requestId = 'req-uuid-001';
  const ts = '1704908010';
  const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
  const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

  const ok = verifyMercadoPagoWebhookSignature({
    xSignature: `ts=${ts},v1=${v1}`,
    xRequestId: requestId,
    dataId,
    webhookSecret: secret
  });
  assert.equal(ok.valid, true);

  // Tampered dataId must fail
  const tampered = verifyMercadoPagoWebhookSignature({
    xSignature: `ts=${ts},v1=${v1}`,
    xRequestId: requestId,
    dataId: '9999999999',
    webhookSecret: secret
  });
  assert.equal(tampered.valid, false);

  // Wrong secret must fail
  const wrongSecret = verifyMercadoPagoWebhookSignature({
    xSignature: `ts=${ts},v1=${v1}`,
    xRequestId: requestId,
    dataId,
    webhookSecret: 'wrong-secret'
  });
  assert.equal(wrongSecret.valid, false);

  // Missing header must fail
  const missingSig = verifyMercadoPagoWebhookSignature({
    xSignature: undefined,
    xRequestId: requestId,
    dataId,
    webhookSecret: secret
  });
  assert.equal(missingSig.valid, false);
});

test('buildWebhookUrl normalizes trailing slashes and blocks invalid protocols', () => {
  assert.equal(buildWebhookUrl('http://rifashowgpn.com.br/'), 'http://rifashowgpn.com.br/api/mp/webhook');
  assert.equal(buildWebhookUrl('https://rifashowgpn.com.br'), 'https://rifashowgpn.com.br/api/mp/webhook');
  assert.equal(buildWebhookUrl('javascript:alert(1)'), 'https://rifashowgpn.com.br/api/mp/webhook');
  assert.equal(buildWebhookUrl(''), 'https://rifashowgpn.com.br/api/mp/webhook');
});

test('isPublicNotificationUrl blocks localhost and private IPs while allowing public domains', () => {
  assert.equal(isPublicNotificationUrl('https://rifashowgpn.com.br/api/mp/webhook'), true);
  assert.equal(isPublicNotificationUrl('http://localhost:3000/api/mp/webhook'), false);
  assert.equal(isPublicNotificationUrl('http://127.0.0.1:3000/api/mp/webhook'), false);
  assert.equal(isPublicNotificationUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isPublicNotificationUrl('http://192.168.1.10/api/mp/webhook'), false);
});

test('resolveIdempotencyKey preserves valid UUIDs and generates fresh UUIDs for invalid values', () => {
  const validUuid = '550e8400-e29b-41d4-a716-446655440000';
  assert.equal(resolveIdempotencyKey(validUuid), validUuid);

  const generated = resolveIdempotencyKey('not-a-uuid');
  assert.match(generated, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.notEqual(generated, 'not-a-uuid');
});

test('mapMpStatusToOrderStatus maps Mercado Pago statuses accurately', () => {
  assert.equal(mapMpStatusToOrderStatus('approved'), 'paid');
  assert.equal(mapMpStatusToOrderStatus('pending'), 'pending');
  assert.equal(mapMpStatusToOrderStatus('in_process'), 'pending');
  assert.equal(mapMpStatusToOrderStatus('rejected'), 'rejected');
  assert.equal(mapMpStatusToOrderStatus('cancelled'), 'rejected');
  assert.equal(mapMpStatusToOrderStatus('refunded'), 'rejected');
});

test('computeAuthoritativeAmount & computeAuthoritativePricing enforce R$ 30 (1-5) and R$ 20 (>5) in exact parity with frontend', () => {
  const campaign = { price_per_ticket: 30, bulk_price_per_ticket: 20, bulk_min_exclusive: 5 };

  // 1 número = valor inteiro R$ 30,00
  const one = computeAuthoritativePricing(1, campaign);
  assert.equal(one.unitPrice, 30);
  assert.equal(one.totalAmount, 30);
  assert.equal(one.hasBulkDiscount, false);
  assert.equal(one.discountAmount, 0);

  // 2 a 5 números = R$ 30,00 cada
  assert.equal(computeAuthoritativeAmount(2, campaign), 60);
  assert.equal(computeAuthoritativeAmount(3, campaign), 90);
  assert.equal(computeAuthoritativeAmount(4, campaign), 120);
  const five = computeAuthoritativePricing(5, campaign);
  assert.equal(five.unitPrice, 30);
  assert.equal(five.totalAmount, 150);
  assert.equal(five.hasBulkDiscount, false);
  assert.equal(five.discountAmount, 0);

  // Acima de 5 números (6+) = R$ 20,00 cada
  const six = computeAuthoritativePricing(6, campaign);
  assert.equal(six.unitPrice, 20);
  assert.equal(six.regularTotal, 180);
  assert.equal(six.totalAmount, 120);
  assert.equal(six.discountAmount, 60);
  assert.equal(six.hasBulkDiscount, true);

  assert.equal(computeAuthoritativeAmount(7, campaign), 140);
  assert.equal(computeAuthoritativeAmount(10, campaign), 200);

  // Parity check between backend computeAuthoritativePricing and frontend calculateTicketPricing
  for (const qty of [1, 2, 3, 4, 5, 6, 7, 10, 15, 25]) {
    const serverPricing = computeAuthoritativePricing(qty, campaign);
    const clientPricing = calculateTicketPricing(qty, 30, 20, 5);
    assert.equal(serverPricing.unitPrice, clientPricing.unitPrice);
    assert.equal(serverPricing.totalAmount, clientPricing.total);
    assert.equal(serverPricing.discountAmount, clientPricing.savings);
    assert.equal(serverPricing.hasBulkDiscount, clientPricing.hasBulkDiscount);
  }
});
