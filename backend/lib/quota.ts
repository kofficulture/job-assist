/**
 * Daily free quota and the hourly fresh-lookup brake.
 *
 * The daily counter is a Redis set of company names for one signed-in user and
 * one UTC day. A repeat company is already in the set, so it does not count again.
 * Pro skips the set. The hourly counter stays per IP for every plan.
 */

import { isRedisConfigured, redisCommand, redisPipeline, RedisError } from './redis';

export const FREE_DAILY_LIMIT = 5;
export const PASS_DURATION_MS = 90 * 24 * 60 * 60 * 1000;
export const MONTH_FALLBACK_MS = 32 * 24 * 60 * 60 * 1000;

/** Fresh (uncached) lookups allowed per IP per window. Cache hits are free. */
export const DEFAULT_FRESH_LIMIT = 30;
export const DEFAULT_FRESH_WINDOW_SECONDS = 60 * 60;

export class RateLimitError extends Error {
  readonly limit: number;
  readonly retryAfterSeconds: number;

  constructor(limit: number, retryAfterSeconds: number) {
    super(`Rate limit exceeded: ${limit} fresh company lookups per window`);
    this.name = 'RateLimitError';
    this.limit = limit;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class QuotaError extends Error {
  readonly limit: number;
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(`Daily company limit reached: ${FREE_DAILY_LIMIT}`);
    this.name = 'QuotaError';
    this.limit = FREE_DAILY_LIMIT;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Redis could not answer the daily counter or the plan record. Fail closed. */
export class QuotaUnavailableError extends Error {
  constructor() {
    super('Daily quota is unavailable');
    this.name = 'QuotaUnavailableError';
  }
}

export interface Entitlement {
  plan: 'pro';
  provider: 'paddle' | 'razorpay';
  product: 'monthly' | 'pass';
  periodEnd: number;
  updatedAt: number;
  /** Provider subscription id, for cancelling a recurring plan. */
  subscriptionId?: string | null;
  /** True when the subscription is cancelled but Pro lasts until periodEnd. */
  cancelAtPeriodEnd?: boolean;
}

function freshLimit(): number {
  const n = Number(process.env.DILIGENCE_FRESH_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_FRESH_LIMIT;
}

function freshWindowSeconds(): number {
  const n = Number(process.env.DILIGENCE_FRESH_WINDOW_SECONDS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_FRESH_WINDOW_SECONDS;
}

function rateLimitKey(ip: string, windowSeconds: number): string {
  const safeIp = ip.replace(/[^a-zA-Z0-9.:]/g, '_').slice(0, 80) || 'unknown';
  const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
  return `rl:diligence:v1:${safeIp}:${bucket}`;
}

export function secondsUntilUtcMidnight(now = Date.now()): number {
  const end = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1);
  return Math.max(1, Math.ceil((end - now) / 1000));
}

function utcDay(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function quotaKey(userId: string, now = Date.now()): string {
  return `quota:v1:${userId}:${utcDay(now)}`;
}

function entitlementKey(userId: string): string {
  return `entitlement:v1:${userId}`;
}

export function companyQuotaMember(companyName: string): string {
  return companyName.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Fixed-window counter of fresh lookups for this IP.
 * Fails open: a Redis outage must not take the endpoint down.
 */
export async function consumeHourlyLookup(ip: string): Promise<void> {
  if (!isRedisConfigured()) return;

  const limit = freshLimit();
  const windowSeconds = freshWindowSeconds();
  const key = rateLimitKey(ip, windowSeconds);

  try {
    const [count] = await redisPipeline([
      ['INCR', key],
      ['EXPIRE', key, windowSeconds]
    ]);
    const used = typeof count === 'number' ? count : Number(count);
    if (!Number.isFinite(used) || used <= limit) return;

    const elapsed = Math.floor(Date.now() / 1000) % windowSeconds;
    throw new RateLimitError(limit, Math.max(1, windowSeconds - elapsed));
  } catch (error) {
    if (error instanceof RateLimitError) throw error;
    console.error('[Quota] Hourly limit check failed, allowing request:', error);
  }
}

const RESERVE_COMPANY = `
local added = redis.call('SADD', KEYS[1], ARGV[1])
if added == 0 then
  return 1
end
local count = redis.call('SCARD', KEYS[1])
if count > tonumber(ARGV[2]) then
  redis.call('SREM', KEYS[1], ARGV[1])
  return 0
end
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
end
return 1
`;

/** Reserve one daily slot for a free user. A company already counted today is free. */
export async function consumeDailyCompany(userId: string, companyName: string): Promise<void> {
  if (!isRedisConfigured()) throw new QuotaUnavailableError();
  const member = companyQuotaMember(companyName);
  if (!member) throw new QuotaError(secondsUntilUtcMidnight());

  try {
    const reserved = await redisCommand([
      'EVAL',
      RESERVE_COMPANY,
      1,
      quotaKey(userId),
      member,
      FREE_DAILY_LIMIT,
      secondsUntilUtcMidnight() + 3600
    ]);
    if (Number(reserved) === 1) return;
    throw new QuotaError(secondsUntilUtcMidnight());
  } catch (error) {
    if (error instanceof QuotaError) throw error;
    console.error('[Quota] Daily counter failed:', error);
    throw new QuotaUnavailableError();
  }
}

export async function dailyUsage(userId: string): Promise<number> {
  if (!isRedisConfigured()) throw new QuotaUnavailableError();
  try {
    const count = await redisCommand(['SCARD', quotaKey(userId)]);
    const used = typeof count === 'number' ? count : Number(count);
    return Number.isFinite(used) ? used : 0;
  } catch (error) {
    console.error('[Quota] Daily usage read failed:', error);
    throw new QuotaUnavailableError();
  }
}

export async function remainingDaily(userId: string): Promise<number> {
  const used = await dailyUsage(userId);
  return Math.max(0, FREE_DAILY_LIMIT - used);
}

export function isPro(entitlement: Entitlement | null, now = Date.now()): boolean {
  return !!entitlement && entitlement.plan === 'pro' && entitlement.periodEnd > now;
}

export async function readEntitlement(userId: string): Promise<Entitlement | null> {
  if (!isRedisConfigured()) throw new QuotaUnavailableError();
  try {
    const raw = await redisCommand(['GET', entitlementKey(userId)]);
    if (typeof raw !== 'string' || !raw) return null;
    const parsed = JSON.parse(raw) as Entitlement;
    if (parsed?.plan !== 'pro' || !Number.isFinite(parsed.periodEnd)) return null;
    return parsed;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    console.error('[Quota] Entitlement read failed:', error);
    throw new QuotaUnavailableError();
  }
}

async function writeEntitlement(userId: string, entitlement: Entitlement): Promise<void> {
  if (!isRedisConfigured()) throw new QuotaUnavailableError();
  try {
    await redisCommand(['SET', entitlementKey(userId), JSON.stringify(entitlement)]);
  } catch (error) {
    if (error instanceof RedisError || error instanceof QuotaUnavailableError) throw new QuotaUnavailableError();
    throw new QuotaUnavailableError();
  }
}

/** Paid through `periodEnd`. A later existing end is kept. */
export async function grantPro(input: {
  userId: string;
  provider: Entitlement['provider'];
  product: Entitlement['product'];
  periodEnd: number;
  subscriptionId?: string | null;
  cancelAtPeriodEnd?: boolean;
}): Promise<Entitlement> {
  const existing = await readEntitlement(input.userId);
  const periodEnd = Math.max(input.periodEnd, existing?.periodEnd || 0);
  const samePlan = existing?.provider === input.provider && existing?.product === input.product;
  const subscriptionId =
    input.subscriptionId !== undefined
      ? input.subscriptionId
      : samePlan
        ? existing?.subscriptionId ?? null
        : null;
  const entitlement: Entitlement = {
    plan: 'pro',
    provider: input.provider,
    product: input.product,
    periodEnd,
    updatedAt: Date.now(),
    subscriptionId: subscriptionId || null,
    cancelAtPeriodEnd:
      input.cancelAtPeriodEnd !== undefined
        ? input.cancelAtPeriodEnd
        : samePlan
          ? Boolean(existing?.cancelAtPeriodEnd)
          : false
  };
  await writeEntitlement(input.userId, entitlement);
  return entitlement;
}

/** A cancellation keeps Pro until the paid period ends, and does not extend it. */
export async function endProAt(userId: string, periodEnd: number): Promise<void> {
  const existing = await readEntitlement(userId);
  if (!existing) return;
  await writeEntitlement(userId, {
    ...existing,
    periodEnd,
    cancelAtPeriodEnd: true,
    updatedAt: Date.now()
  });
}

/** Mark a recurring plan as cancelled without shortening the current period. */
export async function markCancelAtPeriodEnd(
  userId: string,
  subscriptionId?: string | null
): Promise<Entitlement | null> {
  const existing = await readEntitlement(userId);
  if (!existing) return null;
  const updated: Entitlement = {
    ...existing,
    subscriptionId: subscriptionId || existing.subscriptionId || null,
    cancelAtPeriodEnd: true,
    updatedAt: Date.now()
  };
  await writeEntitlement(userId, updated);
  return updated;
}

/** Remove the paid record so the next account read is Free. */
export async function clearEntitlement(userId: string): Promise<void> {
  if (!isRedisConfigured()) throw new QuotaUnavailableError();
  try {
    await redisCommand(['DEL', entitlementKey(userId)]);
  } catch (error) {
    console.error('[Quota] Entitlement clear failed:', error);
    throw new QuotaUnavailableError();
  }
}

/**
 * Spend a daily slot (unless the user is Pro) and then the hourly IP slot.
 * The combined diligence lookup charges these separately so cached hits still
 * count toward the daily free limit without spending an hourly slot.
 */
export async function chargeFreshLookup(userId: string, companyName: string, ip: string): Promise<void> {
  const entitlement = await readEntitlement(userId);
  if (!isPro(entitlement)) await consumeDailyCompany(userId, companyName);
  await consumeHourlyLookup(ip);
}
