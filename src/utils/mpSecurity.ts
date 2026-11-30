import crypto from 'crypto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface WebhookSignatureInput {
  xSignature?: string | string[];
  xRequestId?: string | string[];
  dataId?: string | number | null;
  webhookSecret?: string;
}

export interface WebhookSignatureResult {
  valid: boolean;
  reason?: string;
}

/**
 * Validates Mercado Pago Webhook `x-signature` header using HMAC-SHA256 and constant-time comparison.
 * Official manifest template:
 *   id:[data.id_url];request-id:[x-request-id_header];ts:[ts_header];
 * Only present parts are appended to the manifest.
 */
export function verifyMercadoPagoWebhookSignature({
  xSignature,
  xRequestId,
  dataId,
  webhookSecret
}: WebhookSignatureInput): WebhookSignatureResult {
  if (!webhookSecret || !webhookSecret.trim()) {
    return { valid: false, reason: 'missing_secret' };
  }

  const rawSig = Array.isArray(xSignature) ? xSignature[0] : xSignature;
  if (!rawSig || typeof rawSig !== 'string') {
    return { valid: false, reason: 'missing_signature_header' };
  }

  let ts = '';
  let v1 = '';

  const parts = rawSig.split(',');
  for (const part of parts) {
    const [key, value] = part.split('=').map((s) => s.trim());
    if (key === 'ts' && value) ts = value;
    if (key === 'v1' && value) v1 = value;
  }

  if (!ts || !v1 || !/^[a-f0-9]+$/i.test(v1)) {
    return { valid: false, reason: 'malformed_signature_header' };
  }

  const reqId = Array.isArray(xRequestId) ? xRequestId[0] : xRequestId;
  const manifestParts: string[] = [];

  if (dataId !== undefined && dataId !== null && String(dataId).trim() !== '') {
    manifestParts.push(`id:${String(dataId).trim().toLowerCase()};`);
  }
  if (reqId && String(reqId).trim() !== '') {
    manifestParts.push(`request-id:${String(reqId).trim()};`);
  }
  manifestParts.push(`ts:${ts};`);

  const manifest = manifestParts.join('');
  const computedHex = crypto
    .createHmac('sha256', webhookSecret.trim())
    .update(manifest)
    .digest('hex');

  const computedBuf = Buffer.from(computedHex, 'hex');
  const receivedBuf = Buffer.from(v1.toLowerCase(), 'hex');

  if (computedBuf.length !== receivedBuf.length) {
    return { valid: false, reason: 'signature_length_mismatch' };
  }

  const isMatch = crypto.timingSafeEqual(computedBuf, receivedBuf);
  return isMatch ? { valid: true } : { valid: false, reason: 'signature_mismatch' };
}

/**
 * Normalizes SITE_URL and returns the full Mercado Pago webhook URL.
 */
export function buildWebhookUrl(siteUrl?: string): string {
  const fallback = 'https://rifashowgpn.com.br';
  const raw = (siteUrl || '').trim();
  if (!raw) {
    return `${fallback}/api/mp/webhook`;
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return `${fallback}/api/mp/webhook`;
    }
    const cleanOriginAndPath = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    return `${cleanOriginAndPath}/api/mp/webhook`;
  } catch {
    return `${fallback}/api/mp/webhook`;
  }
}

/**
 * Checks whether a notification URL is safe and public (Mercado Pago rejects localhost/private URLs).
 */
export function isPublicNotificationUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns a validated UUID v4 idempotency key (uses caller's UUID if valid, otherwise creates a new one).
 */
export function resolveIdempotencyKey(candidate?: string | string[]): string {
  const raw = Array.isArray(candidate) ? candidate[0] : candidate;
  if (raw && typeof raw === 'string' && UUID_REGEX.test(raw.trim())) {
    return raw.trim();
  }
  return crypto.randomUUID();
}

/**
 * Maps Mercado Pago payment status to internal raffle order status.
 */
export function mapMpStatusToOrderStatus(mpStatus?: string): 'paid' | 'pending' | 'rejected' | 'expired' {
  switch ((mpStatus || '').toLowerCase()) {
    case 'approved':
      return 'paid';
    case 'rejected':
    case 'cancelled':
    case 'refunded':
    case 'charged_back':
      return 'rejected';
    case 'expired':
      return 'expired';
    default:
      return 'pending';
  }
}

export interface AuthoritativePricing {
  ticketCount: number;
  unitPrice: number;
  regularTotal: number;
  totalAmount: number;
  discountAmount: number;
  hasBulkDiscount: boolean;
}

/**
 * Computes full authoritative server-side raffle pricing breakdown (never trust client-sent amounts).
 * Rule: 1 to 5 tickets = R$ 30,00 each; above 5 tickets (6+) = R$ 20,00 each.
 */
export function computeAuthoritativePricing(
  ticketCount: number,
  campaign?: { price_per_ticket?: number; bulk_price_per_ticket?: number; bulk_min_exclusive?: number }
): AuthoritativePricing {
  const safeCount = Math.max(0, Math.floor(ticketCount));
  const basePrice = Number(campaign?.price_per_ticket ?? 30.0);
  const bulkPrice = Number(campaign?.bulk_price_per_ticket ?? 20.0);
  const bulkMinExclusive = Number(campaign?.bulk_min_exclusive ?? 5);
  const hasBulkDiscount = safeCount > bulkMinExclusive;
  const unitPrice = hasBulkDiscount ? bulkPrice : basePrice;
  const regularTotal = Number((safeCount * basePrice).toFixed(2));
  const totalAmount = Number((safeCount * unitPrice).toFixed(2));
  const discountAmount = hasBulkDiscount ? Number((regularTotal - totalAmount).toFixed(2)) : 0;

  return {
    ticketCount: safeCount,
    unitPrice,
    regularTotal,
    totalAmount,
    discountAmount,
    hasBulkDiscount
  };
}

/**
 * Computes authoritative server-side raffle total amount (never trust client-sent amounts).
 */
export function computeAuthoritativeAmount(
  ticketCount: number,
  campaign?: { price_per_ticket?: number; bulk_price_per_ticket?: number; bulk_min_exclusive?: number }
): number {
  return computeAuthoritativePricing(ticketCount, campaign).totalAmount;
}
