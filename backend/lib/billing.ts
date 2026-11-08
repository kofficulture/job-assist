/**
 * Checkout and webhook handling for Paddle (everywhere except India) and Razorpay (India).
 * A verified payment writes a Pro entitlement. The lookup routes read that record.
 */

import { createHmac, timingSafeEqual } from 'crypto';
import { isUuid } from './auth';
import { endProAt, grantPro, MONTH_FALLBACK_MS, PASS_DURATION_MS, type Entitlement } from './quota';

const PADDLE_TOLERANCE_SECONDS = 5 * 60;

export class BillingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BillingConfigError';
  }
}

export class BillingRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BillingRequestError';
  }
}

export function signaturesMatch(expectedHex: string, receivedHex: string): boolean {
  if (!/^[0-9a-f]+$/i.test(expectedHex) || !/^[0-9a-f]+$/i.test(receivedHex)) return false;
  if (expectedHex.length !== receivedHex.length || expectedHex.length % 2 !== 0) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const received = Buffer.from(receivedHex, 'hex');
  if (expected.length === 0 || expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

export function verifyPaddleSignature(rawBody: string, header: string | null, secret: string, now = Date.now()): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(
    header.split(';').map((piece) => {
      const index = piece.indexOf('=');
      return index === -1 ? [piece, ''] : [piece.slice(0, index), piece.slice(index + 1)];
    })
  );
  const timestamp = Number(parts.ts);
  if (!Number.isFinite(timestamp)) return false;
  if (Math.abs(now / 1000 - timestamp) > PADDLE_TOLERANCE_SECONDS) return false;

  const digest = createHmac('sha256', secret).update(`${timestamp}:${rawBody}`).digest('hex');
  const hashes = header
    .split(';')
    .filter((piece) => piece.startsWith('h1='))
    .map((piece) => piece.slice(3));
  return hashes.some((hash) => signaturesMatch(digest, hash));
}

export function verifyRazorpaySignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!header || !secret) return false;
  const digest = createHmac('sha256', secret).update(rawBody).digest('hex');
  return signaturesMatch(digest, header.trim());
}

function paddleEnv(): { api: string; key: string; monthlyPriceId: string; passPriceId: string } {
  const key = process.env.PADDLE_API_KEY || '';
  const monthlyPriceId = process.env.PADDLE_MONTHLY_PRICE_ID || '';
  const passPriceId = process.env.PADDLE_PASS_PRICE_ID || '';
  if (!key || !monthlyPriceId || !passPriceId) {
    throw new BillingConfigError('Paddle is not configured.');
  }
  const sandbox = (process.env.PADDLE_ENV || 'sandbox') !== 'live';
  return {
    api: sandbox ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com',
    key,
    monthlyPriceId,
    passPriceId
  };
}

function razorpayEnv(): { keyId: string; keySecret: string; planId: string; passAmount: number } {
  const keyId = process.env.RAZORPAY_KEY_ID || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
  const planId = process.env.RAZORPAY_MONTHLY_PLAN_ID || '';
  const passAmount = Number(process.env.RAZORPAY_PASS_AMOUNT_PAISE);
  if (!keyId || !keySecret || !planId || !Number.isInteger(passAmount) || passAmount <= 0) {
    throw new BillingConfigError('Razorpay is not configured.');
  }
  return { keyId, keySecret, planId, passAmount };
}

/** Keys only: enough to verify a checkout signature or read a payment. */
function razorpayKeys(): { keyId: string; keySecret: string } {
  const keyId = process.env.RAZORPAY_KEY_ID || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
  if (!keyId || !keySecret) {
    throw new BillingConfigError('Razorpay is not configured.');
  }
  return { keyId, keySecret };
}

function razorpayAuth(keys: { keyId: string; keySecret: string }): string {
  return Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64');
}

async function razorpayGet<T extends Record<string, unknown>>(path: string, auth: string): Promise<T> {
  const response = await fetch(`https://api.razorpay.com/v1${path}`, {
    headers: { Authorization: `Basic ${auth}` },
    cache: 'no-store'
  });
  const body = (await response.json().catch(() => ({}))) as T & { error?: { description?: string } };
  if (!response.ok) {
    throw new BillingRequestError(body.error?.description || 'Razorpay could not verify the payment.');
  }
  return body;
}

export interface CheckoutResult {
  provider: 'paddle' | 'razorpay';
  url?: string;
  keyId?: string;
  subscriptionId?: string;
  orderId?: string;
  amount?: number;
  currency?: string;
  description: string;
}

async function paddleCheckout(userId: string, product: 'monthly' | 'pass'): Promise<CheckoutResult> {
  const env = paddleEnv();
  const priceId = product === 'monthly' ? env.monthlyPriceId : env.passPriceId;
  const response = await fetch(`${env.api}/transactions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.key}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      items: [{ price_id: priceId, quantity: 1 }],
      custom_data: { user_id: userId, product },
      collection_mode: 'automatic'
    }),
    cache: 'no-store'
  });
  const body = (await response.json().catch(() => ({}))) as {
    data?: { checkout?: { url?: string } };
    error?: { detail?: string };
  };
  const url = body.data?.checkout?.url;
  if (!response.ok || !url) {
    throw new BillingRequestError(body.error?.detail || 'Paddle could not start checkout.');
  }
  return {
    provider: 'paddle',
    url,
    description: product === 'monthly' ? 'Monthly subscription' : '90-day pass'
  };
}

async function razorpayCheckout(userId: string, product: 'monthly' | 'pass'): Promise<CheckoutResult> {
  const env = razorpayEnv();
  const auth = Buffer.from(`${env.keyId}:${env.keySecret}`).toString('base64');
  const description = product === 'monthly' ? 'Monthly subscription' : '90-day pass';

  if (product === 'monthly') {
    const response = await fetch('https://api.razorpay.com/v1/subscriptions', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        plan_id: env.planId,
        total_count: 12,
        customer_notify: 1,
        notes: { user_id: userId, product }
      }),
      cache: 'no-store'
    });
    const body = (await response.json().catch(() => ({}))) as { id?: string; error?: { description?: string } };
    if (!response.ok || !body.id) {
      throw new BillingRequestError(body.error?.description || 'Razorpay could not start the subscription.');
    }
    return {
      provider: 'razorpay',
      keyId: env.keyId,
      subscriptionId: body.id,
      description
    };
  }

  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      amount: env.passAmount,
      currency: 'INR',
      receipt: `pass_${userId.replace(/-/g, '').slice(0, 12)}_${Date.now().toString(36)}`.slice(0, 40),
      notes: { user_id: userId, product }
    }),
    cache: 'no-store'
  });
  const body = (await response.json().catch(() => ({}))) as {
    id?: string;
    amount?: number;
    currency?: string;
    error?: { description?: string };
  };
  if (!response.ok || !body.id) {
    throw new BillingRequestError(body.error?.description || 'Razorpay could not start the pass checkout.');
  }
  return {
    provider: 'razorpay',
    keyId: env.keyId,
    orderId: body.id,
    amount: body.amount,
    currency: body.currency || 'INR',
    description
  };
}

export async function startCheckout(userId: string, country: string, product: 'monthly' | 'pass'): Promise<CheckoutResult> {
  if (country.toUpperCase() === 'IN') return razorpayCheckout(userId, product);
  return paddleCheckout(userId, product);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function userIdFrom(value: unknown): string | null {
  const notes = asRecord(value);
  const id = notes.user_id;
  return typeof id === 'string' && isUuid(id) ? id : null;
}

function productFrom(value: unknown, priceId?: string): 'monthly' | 'pass' | null {
  const record = asRecord(value);
  if (record.product === 'monthly' || record.product === 'pass') return record.product;
  if (priceId && priceId === process.env.PADDLE_PASS_PRICE_ID) return 'pass';
  if (priceId && priceId === process.env.PADDLE_MONTHLY_PRICE_ID) return 'monthly';
  return null;
}

function periodEndFrom(iso: unknown, product: 'monthly' | 'pass', now: number): number {
  if (typeof iso === 'string') {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed) && parsed > now) return parsed;
  }
  return now + (product === 'pass' ? PASS_DURATION_MS : MONTH_FALLBACK_MS);
}

/** Apply one verified Paddle notification. Unknown events are ignored. */
export async function applyPaddleEvent(event: unknown, now = Date.now()): Promise<Entitlement | null> {
  const body = asRecord(event);
  const type = typeof body.event_type === 'string' ? body.event_type : '';
  const data = asRecord(body.data);
  const custom = asRecord(data.custom_data);
  const userId = userIdFrom(custom);
  const items = Array.isArray(data.items) ? data.items : [];
  const firstItem = asRecord(items[0]);
  const price = asRecord(firstItem.price);
  const priceId = typeof price.id === 'string' ? price.id : undefined;
  const product = productFrom(custom, priceId);

  if (!userId || !product) return null;

  const status = typeof data.status === 'string' ? data.status : '';
  if (type === 'subscription.updated' && (status === 'canceled' || status === 'cancelled')) {
    const current = asRecord(data.current_billing_period);
    const ends = typeof current.ends_at === 'string' ? Date.parse(current.ends_at) : now;
    await endProAt(userId, Number.isFinite(ends) ? ends : now);
    return null;
  }

  if (type === 'transaction.completed' || type === 'subscription.activated' || type === 'subscription.updated') {
    const billing = asRecord(data.billing_period);
    const current = asRecord(data.current_billing_period);
    const periodEnd = periodEndFrom(billing.ends_at || current.ends_at, product, now);
    return grantPro({ userId, provider: 'paddle', product, periodEnd });
  }

  if (type === 'subscription.canceled' || type === 'subscription.cancelled') {
    const current = asRecord(data.current_billing_period);
    const ends = typeof current.ends_at === 'string' ? Date.parse(current.ends_at) : now;
    await endProAt(userId, Number.isFinite(ends) ? ends : now);
  }

  return null;
}

/** Apply one verified Razorpay webhook. Unknown events are ignored. */
export async function applyRazorpayEvent(event: unknown, now = Date.now()): Promise<Entitlement | null> {
  const body = asRecord(event);
  const type = typeof body.event === 'string' ? body.event : '';
  const payload = asRecord(body.payload);
  const payment = asRecord(asRecord(payload.payment).entity);
  const subscription = asRecord(asRecord(payload.subscription).entity);
  const source = type.startsWith('subscription.') ? subscription : payment;
  const userId = userIdFrom(asRecord(source.notes));
  const product = productFrom(asRecord(source.notes));
  if (!userId || !product) return null;

  if (type === 'payment.captured' && product === 'pass') {
    return grantPro({ userId, provider: 'razorpay', product, periodEnd: now + PASS_DURATION_MS });
  }

  if (type === 'subscription.activated' || type === 'subscription.charged') {
    const currentEnd = Number(subscription.current_end);
    const periodEnd = Number.isFinite(currentEnd) && currentEnd > 0 ? currentEnd * 1000 : now + MONTH_FALLBACK_MS;
    return grantPro({ userId, provider: 'razorpay', product: 'monthly', periodEnd });
  }

  if (type === 'subscription.cancelled' || type === 'subscription.completed') {
    const currentEnd = Number(subscription.current_end);
    await endProAt(userId, Number.isFinite(currentEnd) && currentEnd > 0 ? currentEnd * 1000 : now);
  }

  return null;
}

export interface RazorpayConfirmation {
  paymentId: string;
  orderId?: string;
  subscriptionId?: string;
  signature: string;
}

/**
 * Confirm a Razorpay checkout from the browser callback, without waiting for a
 * webhook. The checkout signature is verified with the key secret, then the
 * payment/subscription is read back from Razorpay before Pro is granted.
 */
export async function confirmRazorpay(userId: string, input: RazorpayConfirmation, now = Date.now()): Promise<Entitlement> {
  const keys = razorpayKeys();
  const auth = razorpayAuth(keys);
  const paymentId = input.paymentId.trim();
  const orderId = (input.orderId || '').trim();
  const subscriptionId = (input.subscriptionId || '').trim();
  const signature = input.signature.trim();
  if (!paymentId || !signature || (!orderId && !subscriptionId)) {
    throw new BillingRequestError('The payment details are incomplete.');
  }

  const signed = subscriptionId ? `${paymentId}|${subscriptionId}` : `${orderId}|${paymentId}`;
  if (!verifyRazorpaySignature(signed, signature, keys.keySecret)) {
    throw new BillingRequestError('The payment signature is invalid.');
  }

  if (subscriptionId) {
    let lastStatus = '';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000));
      const subscription = await razorpayGet<Record<string, unknown>>(
        `/subscriptions/${encodeURIComponent(subscriptionId)}`,
        auth
      );
      if (userIdFrom(asRecord(subscription.notes)) !== userId) {
        throw new BillingRequestError('This payment belongs to another account.');
      }
      lastStatus = typeof subscription.status === 'string' ? subscription.status : '';
      if (lastStatus === 'active' || lastStatus === 'authenticated') {
        const currentEnd = Number(subscription.current_end);
        const periodEnd = Number.isFinite(currentEnd) && currentEnd > 0 ? currentEnd * 1000 : now + MONTH_FALLBACK_MS;
        return grantPro({ userId, provider: 'razorpay', product: 'monthly', periodEnd });
      }
      if (lastStatus === 'cancelled' || lastStatus === 'completed' || lastStatus === 'halted') break;
    }
    throw new BillingRequestError(`The subscription is not active yet (${lastStatus || 'unknown'}).`);
  }

  const payment = await razorpayGet<Record<string, unknown>>(`/payments/${encodeURIComponent(paymentId)}`, auth);
  if (typeof payment.order_id === 'string' && payment.order_id !== orderId) {
    throw new BillingRequestError('The payment does not match this order.');
  }
  const status = typeof payment.status === 'string' ? payment.status : '';
  if (status !== 'captured') {
    throw new BillingRequestError('The payment is not captured yet.');
  }

  const paymentNotes = asRecord(payment.notes);
  let owner = userIdFrom(paymentNotes);
  let product = productFrom(paymentNotes);
  if (!owner || !product) {
    const order = await razorpayGet<Record<string, unknown>>(`/orders/${encodeURIComponent(orderId)}`, auth);
    const orderNotes = asRecord(order.notes);
    if (!owner) owner = userIdFrom(orderNotes);
    if (!product) product = productFrom(orderNotes);
  }
  if (owner !== userId) {
    throw new BillingRequestError('This payment belongs to another account.');
  }
  if (product !== 'pass' && product !== 'monthly') {
    throw new BillingRequestError('This payment is not for a known plan.');
  }

  const periodEnd = product === 'pass' ? now + PASS_DURATION_MS : now + MONTH_FALLBACK_MS;
  return grantPro({ userId, provider: 'razorpay', product, periodEnd });
}

/**
 * Safety net for a missing or delayed webhook: find a currently active
 * subscription or a paid, unexpired pass that belongs to this user.
 */
export async function reconcileRazorpay(userId: string, now = Date.now()): Promise<Entitlement | null> {
  const keys = razorpayKeys();
  const auth = razorpayAuth(keys);

  const subscriptions = await razorpayGet<{ items?: unknown[] }>('/subscriptions?count=100', auth);
  for (const raw of Array.isArray(subscriptions.items) ? subscriptions.items : []) {
    const subscription = asRecord(raw);
    if (userIdFrom(asRecord(subscription.notes)) !== userId) continue;
    const status = typeof subscription.status === 'string' ? subscription.status : '';
    if (status !== 'active' && status !== 'authenticated') continue;
    const currentEnd = Number(subscription.current_end);
    const periodEnd = Number.isFinite(currentEnd) && currentEnd > 0 ? currentEnd * 1000 : now + MONTH_FALLBACK_MS;
    if (periodEnd <= now) continue;
    return grantPro({ userId, provider: 'razorpay', product: 'monthly', periodEnd });
  }

  const orders = await razorpayGet<{ items?: unknown[] }>('/orders?count=100', auth);
  for (const raw of Array.isArray(orders.items) ? orders.items : []) {
    const order = asRecord(raw);
    const notes = asRecord(order.notes);
    if (userIdFrom(notes) !== userId || productFrom(notes) !== 'pass') continue;
    if (order.status !== 'paid') continue;
    const created = Number(order.created_at);
    const start = Number.isFinite(created) && created > 0 ? created * 1000 : now;
    const periodEnd = start + PASS_DURATION_MS;
    if (periodEnd <= now) continue;
    return grantPro({ userId, provider: 'razorpay', product: 'pass', periodEnd });
  }

  return null;
}
