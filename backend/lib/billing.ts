/**
 * Checkout and webhook handling for Paddle (everywhere except India) and Razorpay (India).
 * A verified payment writes a Pro entitlement. The lookup routes read that record.
 */

import { createHmac, timingSafeEqual } from 'crypto';
import { isUuid } from './auth';
import { logAccountEvent } from './events';
import {
  clearEntitlement,
  endProAt,
  grantPro,
  isPro,
  markCancelAtPeriodEnd,
  MONTH_FALLBACK_MS,
  PASS_DURATION_MS,
  readEntitlement,
  type Entitlement
} from './quota';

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

function paddleApi(): { api: string; key: string } {
  const key = process.env.PADDLE_API_KEY || '';
  if (!key) throw new BillingConfigError('Paddle is not configured.');
  const sandbox = (process.env.PADDLE_ENV || 'sandbox') !== 'live';
  return {
    api: sandbox ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com',
    key
  };
}

function paddleEnv(): { api: string; key: string; monthlyPriceId: string; passPriceId: string } {
  const monthlyPriceId = process.env.PADDLE_MONTHLY_PRICE_ID || '';
  const passPriceId = process.env.PADDLE_PASS_PRICE_ID || '';
  if (!monthlyPriceId || !passPriceId) {
    throw new BillingConfigError('Paddle is not configured.');
  }
  return { ...paddleApi(), monthlyPriceId, passPriceId };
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
export async function applyPaddleEvent(
  event: unknown,
  now = Date.now(),
  providerEventId?: string | null
): Promise<Entitlement | null> {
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
  const eventId =
    providerEventId ||
    (typeof body.event_id === 'string' ? body.event_id : null) ||
    (typeof body.notification_id === 'string' ? body.notification_id : null);

  if (!userId || !product) return null;

  const subscriptionId =
    type.startsWith('subscription.') && typeof data.id === 'string'
      ? data.id
      : typeof data.subscription_id === 'string'
        ? data.subscription_id
        : null;

  const status = typeof data.status === 'string' ? data.status : '';
  if (type === 'subscription.updated' && (status === 'canceled' || status === 'cancelled')) {
    const current = asRecord(data.current_billing_period);
    const ends = typeof current.ends_at === 'string' ? Date.parse(current.ends_at) : now;
    await endProAt(userId, Number.isFinite(ends) ? ends : now);
    await logAccountEvent({
      userId,
      eventType: 'subscription_ended',
      eventId: eventId ? `paddle:ended:${eventId}` : undefined,
      provider: 'paddle',
      product,
      subscriptionId,
      periodEnd: Number.isFinite(ends) ? ends : now,
      properties: { source: 'paddle_webhook', paddle_event: type }
    });
    return null;
  }

  if (type === 'transaction.completed' || type === 'subscription.activated' || type === 'subscription.updated') {
    const billing = asRecord(data.billing_period);
    const current = asRecord(data.current_billing_period);
    const periodEnd = periodEndFrom(billing.ends_at || current.ends_at, product, now);
    const scheduled = asRecord(data.scheduled_change);
    const entitlement = await grantPro({
      userId,
      provider: 'paddle',
      product,
      periodEnd,
      subscriptionId: product === 'monthly' ? subscriptionId : null,
      cancelAtPeriodEnd: scheduled.action === 'cancel'
    });
    const eventType =
      product === 'pass'
        ? 'pass_activated'
        : type === 'subscription.activated'
          ? 'subscription_activated'
          : 'subscription_renewed';
    await logAccountEvent({
      userId,
      eventType,
      eventId: eventId ? `paddle:${eventType}:${eventId}` : undefined,
      provider: 'paddle',
      product,
      subscriptionId: entitlement.subscriptionId,
      periodEnd: entitlement.periodEnd,
      properties: { source: 'paddle_webhook', paddle_event: type }
    });
    return entitlement;
  }

  if (type === 'subscription.canceled' || type === 'subscription.cancelled') {
    const current = asRecord(data.current_billing_period);
    const ends = typeof current.ends_at === 'string' ? Date.parse(current.ends_at) : now;
    await endProAt(userId, Number.isFinite(ends) ? ends : now);
    await logAccountEvent({
      userId,
      eventType: 'subscription_ended',
      eventId: eventId ? `paddle:ended:${eventId}` : undefined,
      provider: 'paddle',
      product,
      subscriptionId,
      periodEnd: Number.isFinite(ends) ? ends : now,
      properties: { source: 'paddle_webhook', paddle_event: type }
    });
  }

  return null;
}

/** Apply one verified Razorpay webhook. Unknown events are ignored. */
export async function applyRazorpayEvent(
  event: unknown,
  now = Date.now(),
  providerEventId?: string | null
): Promise<Entitlement | null> {
  const body = asRecord(event);
  const type = typeof body.event === 'string' ? body.event : '';
  const payload = asRecord(body.payload);
  const payment = asRecord(asRecord(payload.payment).entity);
  const subscription = asRecord(asRecord(payload.subscription).entity);
  const source = type.startsWith('subscription.') ? subscription : payment;
  const userId = userIdFrom(asRecord(source.notes));
  const product = productFrom(asRecord(source.notes));
  if (!userId || !product) return null;

  const subscriptionId = typeof subscription.id === 'string' ? subscription.id : null;
  const eventId = providerEventId || null;

  if (type === 'payment.captured' && product === 'pass') {
    const entitlement = await grantPro({
      userId,
      provider: 'razorpay',
      product,
      periodEnd: now + PASS_DURATION_MS,
      subscriptionId: null
    });
    await logAccountEvent({
      userId,
      eventType: 'pass_activated',
      eventId: eventId ? `razorpay:pass_activated:${eventId}` : undefined,
      provider: 'razorpay',
      product,
      subscriptionId: entitlement.subscriptionId,
      periodEnd: entitlement.periodEnd,
      properties: { source: 'razorpay_webhook', razorpay_event: type, paymentId: payment.id ?? null }
    });
    return entitlement;
  }

  if (type === 'subscription.activated' || type === 'subscription.charged') {
    const currentEnd = Number(subscription.current_end);
    const periodEnd = Number.isFinite(currentEnd) && currentEnd > 0 ? currentEnd * 1000 : now + MONTH_FALLBACK_MS;
    const entitlement = await grantPro({
      userId,
      provider: 'razorpay',
      product: 'monthly',
      periodEnd,
      subscriptionId,
      cancelAtPeriodEnd: false
    });
    const eventType = type === 'subscription.charged' ? 'subscription_renewed' : 'subscription_activated';
    await logAccountEvent({
      userId,
      eventType,
      eventId: eventId ? `razorpay:${eventType}:${eventId}` : undefined,
      provider: 'razorpay',
      product: 'monthly',
      subscriptionId: entitlement.subscriptionId,
      periodEnd: entitlement.periodEnd,
      properties: { source: 'razorpay_webhook', razorpay_event: type }
    });
    return entitlement;
  }

  if (type === 'subscription.cancelled' || type === 'subscription.completed') {
    const currentEnd = Number(subscription.current_end);
    const ends = Number.isFinite(currentEnd) && currentEnd > 0 ? currentEnd * 1000 : now;
    await endProAt(userId, ends);
    await logAccountEvent({
      userId,
      eventType: 'subscription_ended',
      eventId: eventId ? `razorpay:ended:${eventId}` : undefined,
      provider: 'razorpay',
      product,
      subscriptionId,
      periodEnd: ends,
      properties: { source: 'razorpay_webhook', razorpay_event: type }
    });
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
        const entitlement = await grantPro({
          userId,
          provider: 'razorpay',
          product: 'monthly',
          periodEnd,
          subscriptionId,
          cancelAtPeriodEnd: false
        });
        await logAccountEvent({
          userId,
          eventType: 'subscription_activated',
          eventId: `razorpay:confirm:${paymentId}`,
          provider: 'razorpay',
          product: 'monthly',
          subscriptionId: entitlement.subscriptionId,
          periodEnd: entitlement.periodEnd,
          properties: { source: 'checkout_confirm', subscriptionId }
        });
        return entitlement;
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
  const entitlement = await grantPro({
    userId,
    provider: 'razorpay',
    product,
    periodEnd,
    subscriptionId: null
  });
  const eventType = product === 'pass' ? 'pass_activated' : 'subscription_activated';
  await logAccountEvent({
    userId,
    eventType,
    eventId: `razorpay:confirm:${paymentId}`,
    provider: 'razorpay',
    product,
    subscriptionId: null,
    periodEnd: entitlement.periodEnd,
    properties: { source: 'checkout_confirm', orderId: orderId || null }
  });
  return entitlement;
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
    const subscriptionId = typeof subscription.id === 'string' ? subscription.id : null;
    const entitlement = await grantPro({
      userId,
      provider: 'razorpay',
      product: 'monthly',
      periodEnd,
      subscriptionId,
      cancelAtPeriodEnd: false
    });
    await logAccountEvent({
      userId,
      eventType: 'entitlement_restored',
      eventId: `razorpay:restore:${subscriptionId ?? userId}:${entitlement.periodEnd}`,
      provider: 'razorpay',
      product: 'monthly',
      subscriptionId: entitlement.subscriptionId,
      periodEnd: entitlement.periodEnd,
      properties: { source: 'sync_reconcile' }
    });
    return entitlement;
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
    const orderId = typeof order.id === 'string' ? order.id : null;
    const entitlement = await grantPro({ userId, provider: 'razorpay', product: 'pass', periodEnd, subscriptionId: null });
    await logAccountEvent({
      userId,
      eventType: 'entitlement_restored',
      eventId: `razorpay:restore:pass:${orderId ?? userId}:${entitlement.periodEnd}`,
      provider: 'razorpay',
      product: 'pass',
      subscriptionId: null,
      periodEnd: entitlement.periodEnd,
      properties: { source: 'sync_reconcile', orderId }
    });
    return entitlement;
  }

  return null;
}

/** Read one Paddle subscription and grant Pro if its paid period is still live. */
async function reconcilePaddleSubscription(
  userId: string,
  subscriptionId: string,
  now: number
): Promise<Entitlement | null> {
  const env = paddleApi();
  const response = await fetch(`${env.api}/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    headers: { Authorization: `Bearer ${env.key}` },
    cache: 'no-store'
  });
  if (!response.ok) return null;
  const body = (await response.json().catch(() => ({}))) as { data?: Record<string, unknown> };
  const data = asRecord(body.data);
  const owner = userIdFrom(asRecord(data.custom_data));
  if (owner && owner !== userId) return null;

  const status = typeof data.status === 'string' ? data.status : '';
  if (status !== 'active' && status !== 'trialing') return null;

  const current = asRecord(data.current_billing_period);
  const ends = typeof current.ends_at === 'string' ? Date.parse(current.ends_at) : NaN;
  if (!Number.isFinite(ends) || ends <= now) return null;

  const scheduled = asRecord(data.scheduled_change);
  const entitlement = await grantPro({
    userId,
    provider: 'paddle',
    product: 'monthly',
    periodEnd: ends,
    subscriptionId,
    cancelAtPeriodEnd: scheduled.action === 'cancel'
  });
  await logAccountEvent({
    userId,
    eventType: 'entitlement_restored',
    eventId: `paddle:restore:${subscriptionId}:${entitlement.periodEnd}`,
    provider: 'paddle',
    product: 'monthly',
    subscriptionId: entitlement.subscriptionId,
    periodEnd: entitlement.periodEnd,
    properties: { source: 'sync_reconcile' }
  });
  return entitlement;
}

/**
 * Re-check the provider at login/panel open. An expired or missing local record
 * is restored when the provider still has a paid period, otherwise it is
 * removed so the account is Free.
 */
export async function syncEntitlement(userId: string, now = Date.now()): Promise<Entitlement | null> {
  const existing = await readEntitlement(userId);
  if (isPro(existing, now)) return existing;

  // Only remove the local record when the provider that owns it was checked.
  // A transient network failure must not erase a paid plan. A Paddle record is
  // verified through Paddle, never through the Razorpay lookup.
  const ownedByPaddle = existing?.provider === 'paddle';
  let checked = false;
  let reconciled: Entitlement | null = null;

  try {
    reconciled = await reconcileRazorpay(userId, now);
    checked = !ownedByPaddle;
  } catch (error) {
    if (error instanceof BillingConfigError) checked = !ownedByPaddle;
    else console.error('[Billing sync] Razorpay reconcile failed:', error);
  }
  if (reconciled) return reconciled;

  if (ownedByPaddle) {
    if (!existing?.subscriptionId) {
      // No provider handle to re-check: the local end date is authoritative.
      checked = true;
    } else {
      try {
        reconciled = await reconcilePaddleSubscription(userId, existing.subscriptionId, now);
        checked = true;
      } catch (error) {
        if (error instanceof BillingConfigError) checked = true;
        else console.error('[Billing sync] Paddle reconcile failed:', error);
      }
    }
  }
  if (reconciled) return reconciled;

  if (existing && checked) {
    await clearEntitlement(userId);
    await logAccountEvent({
      userId,
      eventType: 'entitlement_expired',
      eventId: `expire:${userId}:${existing.periodEnd}`,
      provider: existing.provider,
      product: existing.product,
      subscriptionId: existing.subscriptionId ?? null,
      periodEnd: existing.periodEnd,
      properties: { source: 'sync' }
    });
  }
  return null;
}

async function findRazorpaySubscription(
  userId: string,
  subscriptionId: string | null | undefined,
  auth: string
): Promise<Record<string, unknown> | null> {
  if (subscriptionId) {
    try {
      const subscription = await razorpayGet<Record<string, unknown>>(
        `/subscriptions/${encodeURIComponent(subscriptionId)}`,
        auth
      );
      if (userIdFrom(asRecord(subscription.notes)) === userId) return subscription;
    } catch (error) {
      if (!(error instanceof BillingRequestError)) throw error;
      // A stale id should not block the search by user notes below.
    }
  }

  const list = await razorpayGet<{ items?: unknown[] }>('/subscriptions?count=100', auth);
  for (const raw of Array.isArray(list.items) ? list.items : []) {
    const subscription = asRecord(raw);
    if (userIdFrom(asRecord(subscription.notes)) !== userId) continue;
    const status = typeof subscription.status === 'string' ? subscription.status : '';
    if (status === 'active' || status === 'authenticated') return subscription;
  }
  return null;
}

async function cancelRazorpaySubscription(
  userId: string,
  existing: Entitlement,
  now: number
): Promise<string | null> {
  const keys = razorpayKeys();
  const auth = razorpayAuth(keys);
  const subscription = await findRazorpaySubscription(userId, existing.subscriptionId, auth);
  if (!subscription || typeof subscription.id !== 'string') {
    throw new BillingRequestError('No active Razorpay subscription was found for this account.');
  }

  const response = await fetch(
    `https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(subscription.id)}/cancel`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ cancel_at_cycle_end: 1 }),
      cache: 'no-store'
    }
  );
  const body = (await response.json().catch(() => ({}))) as {
    current_end?: number;
    error?: { description?: string };
  };
  if (!response.ok) {
    throw new BillingRequestError(body.error?.description || 'Razorpay could not cancel the subscription.');
  }

  const currentEnd = Number(body.current_end);
  if (Number.isFinite(currentEnd) && currentEnd > 0) {
    await endProAt(userId, currentEnd * 1000);
  }
  return subscription.id;
}

async function cancelPaddleSubscription(userId: string, existing: Entitlement, now: number): Promise<void> {
  if (!existing.subscriptionId) {
    throw new BillingRequestError('The Paddle subscription is missing from this account.');
  }
  const env = paddleApi();
  const response = await fetch(
    `${env.api}/subscriptions/${encodeURIComponent(existing.subscriptionId)}/cancel`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.key}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ effective_from: 'next_billing_period' }),
      cache: 'no-store'
    }
  );
  const body = (await response.json().catch(() => ({}))) as {
    data?: Record<string, unknown>;
    error?: { detail?: string };
  };
  if (!response.ok) {
    throw new BillingRequestError(body.error?.detail || 'Paddle could not cancel the subscription.');
  }

  const current = asRecord(asRecord(body.data).current_billing_period);
  const ends = typeof current.ends_at === 'string' ? Date.parse(current.ends_at) : NaN;
  if (Number.isFinite(ends) && ends > now) {
    await endProAt(userId, ends);
  }
}

/**
 * Cancel the recurring plan at the end of the current period. The one-time pass
 * has no renewal, so it cannot be cancelled.
 */
export async function cancelSubscription(userId: string, now = Date.now()): Promise<Entitlement> {
  const existing = await readEntitlement(userId);
  if (!existing || !isPro(existing, now)) {
    throw new BillingRequestError('There is no active subscription to cancel.');
  }
  if (existing.product !== 'monthly') {
    throw new BillingRequestError('The 90-day pass does not renew, so there is nothing to cancel.');
  }
  if (existing.cancelAtPeriodEnd) return existing;

  let subscriptionId = existing.subscriptionId ?? null;
  if (existing.provider === 'razorpay') {
    subscriptionId = await cancelRazorpaySubscription(userId, existing, now);
  } else {
    await cancelPaddleSubscription(userId, existing, now);
  }

  const updated = await markCancelAtPeriodEnd(userId, subscriptionId);
  const cancelled = updated || { ...existing, subscriptionId, cancelAtPeriodEnd: true };
  await logAccountEvent({
    userId,
    eventType: 'cancel_scheduled',
    eventId: `cancel:${subscriptionId ?? `${userId}:${existing.periodEnd}`}`,
    provider: existing.provider,
    product: existing.product,
    subscriptionId,
    periodEnd: cancelled.periodEnd,
    properties: { source: 'account_panel' }
  });
  return cancelled;
}
