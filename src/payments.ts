import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { CommerceError } from './commerce.js';
import { getDb } from './db.js';
import type { PaymentMethod, PaymentRecord, PaymentStatus, User } from './types.js';

interface PaymentRow {
  id: string;
  user_id: string;
  confirmation_id: string;
  order_id: string | null;
  amount: number;
  method: string;
  provider: string;
  status: string;
  gateway_order_id: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
}

function rowToPayment(r: PaymentRow): PaymentRecord {
  return {
    id: r.id,
    user_id: r.user_id,
    confirmation_id: r.confirmation_id,
    order_id: r.order_id,
    amount: r.amount,
    method: r.method as PaymentMethod,
    provider: r.provider,
    status: r.status as PaymentStatus,
    gateway_order_id: r.gateway_order_id,
    failure_reason: r.failure_reason,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

function buildUpiUri(paymentId: string, amount: number): { upiUri: string | null; merchantConfigured: boolean } {
  const merchantUpi = process.env.MERCHANT_UPI_ID?.trim();
  const merchantName = process.env.MERCHANT_NAME?.trim() || 'Twiggy Genie';
  if (!merchantUpi) {
    return { upiUri: null, merchantConfigured: false };
  }
  // Use encodeURIComponent (spaces as %20, not +) for strict compatibility with PhonePe, GPay, and Paytm.
  const qs = [
    `pa=${encodeURIComponent(merchantUpi)}`,
    `pn=${encodeURIComponent(merchantName)}`,
    `am=${amount.toFixed(2)}`,
    `cu=INR`,
    `tn=${encodeURIComponent(`Twiggy Order ${paymentId}`)}`,
  ].join('&');
  return { upiUri: `upi://pay?${qs}`, merchantConfigured: true };
}

async function attachQrFields(record: PaymentRecord): Promise<PaymentRecord> {
  const { upiUri, merchantConfigured } = buildUpiUri(record.id, record.amount);
  let qrSvg: string | null = null;
  if (upiUri && record.method === 'UPI') {
    qrSvg = await QRCode.toString(upiUri, { type: 'svg', width: 210, margin: 1 });
  }
  return {
    ...record,
    upi_uri: upiUri,
    qr_svg: qrSvg,
    merchant_configured: merchantConfigured,
  };
}

export async function createPaymentIntent(
  user: User,
  confirmationId: string,
  method: PaymentMethod,
  provider?: string
): Promise<PaymentRecord> {
  const db = getDb();
  const conf = db
    .prepare('SELECT * FROM order_confirmations WHERE id = ? AND user_id = ?')
    .get(confirmationId, user.id) as
    | { id: string; total: number; expires_at: string; used: number }
    | undefined;

  if (!conf) {
    throw new CommerceError('INVALID_CONFIRMATION_ID', 'Invalid confirmation ID.', 400);
  }
  if (conf.used === 1) {
    throw new CommerceError('CONFIRMATION_ALREADY_USED', 'Order already placed for this confirmation.', 409);
  }
  if (new Date(conf.expires_at).getTime() < Date.now()) {
    throw new CommerceError('CONFIRMATION_EXPIRED', 'Confirmation ID expired. Preview order again.', 400);
  }

  // Prevent duplicate paid payment for same confirmation
  const existingPaid = db
    .prepare("SELECT * FROM payments WHERE confirmation_id = ? AND user_id = ? AND status = 'PAID'")
    .get(confirmationId, user.id) as unknown as PaymentRow | undefined;
  if (existingPaid) {
    throw new CommerceError(
      'DUPLICATE_PAYMENT',
      `Payment ${existingPaid.id} is already verified for this confirmation.`,
      409,
      { payment: rowToPayment(existingPaid) }
    );
  }

  const paymentId = `PAY-${crypto.randomUUID().slice(0, 10).toUpperCase()}`;
  const now = new Date().toISOString();
  const resolvedProvider =
    provider?.trim() ||
    (method === 'COD'
      ? 'Cash on Delivery'
      : method === 'UPI'
      ? 'UPI QR / App'
      : method);

  if (method === 'COD') {
    db.prepare(
      `INSERT INTO payments (id, user_id, confirmation_id, amount, method, provider, status, gateway_order_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'COD', ?, 'PAY_ON_DELIVERY', NULL, ?, ?)`
    ).run(paymentId, user.id, confirmationId, conf.total, resolvedProvider, now, now);
    return attachQrFields(getPaymentById(user, paymentId));
  }

  // Free UPI / local dev payment intent starts as PENDING (never marked PAID until verified)
  const refId = `UPI-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  db.prepare(
    `INSERT INTO payments (id, user_id, confirmation_id, amount, method, provider, status, gateway_order_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`
  ).run(paymentId, user.id, confirmationId, conf.total, method, resolvedProvider, refId, now, now);

  return attachQrFields(getPaymentById(user, paymentId));
}

export function getPaymentById(user: User, paymentId: string): PaymentRecord {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM payments WHERE id = ? AND user_id = ?')
    .get(paymentId, user.id) as unknown as PaymentRow | undefined;
  if (!row) {
    throw new CommerceError('PAYMENT_NOT_FOUND', `Payment ${paymentId} not found.`, 404);
  }
  return rowToPayment(row);
}

/**
 * Local development simulated payment verification (since free UPI QR/links
 * cannot independently verify bank settlement without a bank/gateway webhook).
 */
export function verifyPayment(
  user: User,
  paymentId: string,
  outcome: 'success' | 'failed',
  options: { failure_reason?: string } = {}
): PaymentRecord {
  const db = getDb();
  const existing = getPaymentById(user, paymentId);

  if (existing.status === 'PAID') {
    throw new CommerceError('DUPLICATE_PAYMENT', 'Payment has already been verified.', 409);
  }

  const now = new Date().toISOString();

  if (outcome === 'failed') {
    const reason = options.failure_reason || 'Payment declined or cancelled in UPI app.';
    db.prepare('UPDATE payments SET status = ?, failure_reason = ?, updated_at = ? WHERE id = ?').run(
      'FAILED',
      reason,
      now,
      paymentId
    );
    return getPaymentById(user, paymentId);
  }

  db.prepare('UPDATE payments SET status = ?, failure_reason = NULL, updated_at = ? WHERE id = ?').run(
    'PAID',
    now,
    paymentId
  );
  return getPaymentById(user, paymentId);
}
