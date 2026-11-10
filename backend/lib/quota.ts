/**
 * Plan entitlement and the daily free quota.
 *
 * Postgres is the system of record:
 *   user_subscriptions   current plan, provider ids, period end, cancel flag
 *   user_daily_quota     distinct companies counted for one UTC day
 *
 * Redis keeps two things only:
 *   entitlement:v1:<user>  a 5-minute cache of user_subscriptions
 *   rl:diligence:v1:<ip>   the hourly fresh-lookup brake (unchanged)
 *
 * If Redis is down, entitlement reads fall through to Postgres and the hourly
 * brake fails open. If Postgres is down, the daily quota fails closed.
 */

import { dbRpc, dbSelect, isDbConfigured } from './db';
import { isRedisConfigured, redisCommand, redisPipeline } from './redis';

export const FREE_DAILY_LIMIT = 5;
export const PASS_DURATION_MS = 90 * 24 * 60 * 60 * 1000;
export const MONTH_FALLBACK_MS = 32 * 24 * 60 * 60 * 1000;

/** How long the entitlement row is cached in Redis. Writes delete the key. */
const ENTITLEMENT_CACHE_TTL_SECONDS = 5 * 60;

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

/** Postgres could not answer the daily counter or the plan record. Fail closed. */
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

/** One row from public.user_subscriptions. */
interface UserSubscriptionRow {
  user_id: string;
  plan: 'free' | 'pro';
  status: string;
  provider: 'paddle' | 'razorpay' | null;
  product: 'monthly' | 'pass' | null;
  provider_subscription_id: string | null;
  period_end: string | null;
  cancel_at_period_end: boolean;
  updated_at: string;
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

/**
 * Reserve one daily slot for a free user. A company already counted today is
 * free. Returns the number of distinct companies used today after the charge.
 */
export async function consumeDailyCompany(userId: string, companyName: string): Promise<number> {
  if (!isDbConfigured()) throw new QuotaUnavailableError();
  const member = companyQuotaMember(companyName);
  if (!member) throw new QuotaError(secondsUntilUtcMidnight());

  let result: { allowed?: boolean; used?: number } | undefined;
  try {
    const response = await dbRpc<
      { allowed?: boolean; used?: number } | { allowed?: boolean; used?: number }[]
    >('charge_company', {
      p_user: userId,
      p_company: member,
      p_limit: FREE_DAILY_LIMIT
    });
    result = Array.isArray(response) ? response[0] : response;
  } catch (error) {
    console.error('[Quota] Daily counter failed:', error);
    throw new QuotaUnavailableError();
  }

  if (result?.allowed) {
    const used = Number(result.used);
    return Number.isFinite(used) && used > 0 ? used : 0;
  }
  throw new QuotaError(secondsUntilUtcMidnight());
}

export async function dailyUsage(userId: string): Promise<number> {
  if (!isDbConfigured()) throw new QuotaUnavailableError();
  try {
    const rows = await dbSelect<{ used: number }>(
      'user_daily_quota',
      `select=used&user_id=eq.${encodeURIComponent(userId)}&day=eq.${utcDay()}&limit=1`
    );
    const used = Number(rows[0]?.used);
    return Number.isFinite(used) && used > 0 ? used : 0;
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

function entitlementFromRow(row: UserSubscriptionRow | null | undefined): Entitlement | null {
  if (!row || row.plan !== 'pro') return null;
  if (row.provider !== 'razorpay' && row.provider !== 'paddle') return null;
  if (row.product !== 'monthly' && row.product !== 'pass') return null;

  const periodEnd = row.period_end ? Date.parse(row.period_end) : NaN;
  if (!Number.isFinite(periodEnd)) return null;

  const updatedAt = row.updated_at ? Date.parse(row.updated_at) : NaN;
  return {
    plan: 'pro',
    provider: row.provider,
    product: row.product,
    periodEnd,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
    subscriptionId: row.provider_subscription_id,
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end)
  };
}

/**
 * Cache read. `undefined` means a miss, `null` means a cached "Free". Both are
 * distinct from a Pro entitlement.
 */
async function readCachedEntitlement(userId: string): Promise<Entitlement | null | undefined> {
  if (!isRedisConfigured()) return undefined;
  try {
    const raw = await redisCommand(['GET', entitlementKey(userId)]);
    if (typeof raw !== 'string' || !raw) return undefined;
    const parsed = JSON.parse(raw) as Entitlement | null;
    if (parsed === null) return null;
    if (parsed?.plan !== 'pro' || !Number.isFinite(parsed.periodEnd)) return undefined;
    return parsed;
  } catch (error) {
    console.error('[Quota] Entitlement cache read failed, reading Postgres:', error);
    return undefined;
  }
}

async function writeCachedEntitlement(userId: string, entitlement: Entitlement | null): Promise<void> {
  if (!isRedisConfigured()) return;
  try {
    await redisCommand([
      'SET',
      entitlementKey(userId),
      JSON.stringify(entitlement),
      'EX',
      ENTITLEMENT_CACHE_TTL_SECONDS
    ]);
  } catch (error) {
    // A cache write failure only costs the next read a Postgres round trip.
    console.error('[Quota] Entitlement cache write failed:', error);
  }
}

async function invalidateCachedEntitlement(userId: string): Promise<void> {
  if (!isRedisConfigured()) return;
  try {
    await redisCommand(['DEL', entitlementKey(userId)]);
  } catch (error) {
    // Postgres already committed. The stale value lives for at most the TTL.
    console.error('[Quota] Entitlement cache invalidate failed:', error);
  }
}

function periodEndIso(periodEnd: number): string {
  return new Date(periodEnd).toISOString();
}

/** Read the current plan. Postgres first, with Redis as a short-lived cache. */
export async function readEntitlement(userId: string): Promise<Entitlement | null> {
  const cached = await readCachedEntitlement(userId);
  if (cached !== undefined) return cached;

  if (!isDbConfigured()) throw new QuotaUnavailableError();

  let row: UserSubscriptionRow | null = null;
  try {
    const rows = await dbSelect<UserSubscriptionRow>(
      'user_subscriptions',
      `select=*&user_id=eq.${encodeURIComponent(userId)}&limit=1`
    );
    row = rows[0] ?? null;
  } catch (error) {
    console.error('[Quota] Entitlement read failed:', error);
    throw new QuotaUnavailableError();
  }

  const entitlement = entitlementFromRow(row);
  await writeCachedEntitlement(userId, entitlement);
  return entitlement;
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
  if (!isDbConfigured()) throw new QuotaUnavailableError();

  let response: UserSubscriptionRow | UserSubscriptionRow[] | null;
  try {
    response = await dbRpc<UserSubscriptionRow | UserSubscriptionRow[] | null>('grant_pro', {
      p_user: input.userId,
      p_provider: input.provider,
      p_product: input.product,
      p_period_end: periodEndIso(input.periodEnd),
      p_subscription_id: input.subscriptionId ?? null,
      p_cancel_at_period_end: input.cancelAtPeriodEnd ?? null
    });
  } catch (error) {
    console.error('[Quota] Entitlement grant failed:', error);
    throw new QuotaUnavailableError();
  }

  await invalidateCachedEntitlement(input.userId);

  const row = Array.isArray(response) ? response[0] : response;
  const entitlement = entitlementFromRow(row ?? null);
  if (!entitlement) throw new QuotaUnavailableError();
  return entitlement;
}

/** A cancellation keeps Pro until the paid period ends, and does not extend it. */
export async function endProAt(userId: string, periodEnd: number): Promise<void> {
  if (!isDbConfigured()) throw new QuotaUnavailableError();
  try {
    await dbRpc<null>('end_pro_at', {
      p_user: userId,
      p_period_end: periodEndIso(periodEnd)
    });
  } catch (error) {
    console.error('[Quota] Entitlement end update failed:', error);
    throw new QuotaUnavailableError();
  }
  await invalidateCachedEntitlement(userId);
}

/** Mark a recurring plan as cancelled without shortening the current period. */
export async function markCancelAtPeriodEnd(
  userId: string,
  subscriptionId?: string | null
): Promise<Entitlement | null> {
  if (!isDbConfigured()) throw new QuotaUnavailableError();

  let response: UserSubscriptionRow | UserSubscriptionRow[] | null;
  try {
    response = await dbRpc<UserSubscriptionRow | UserSubscriptionRow[] | null>(
      'mark_cancel_at_period_end',
      {
        p_user: userId,
        p_subscription_id: subscriptionId ?? null
      }
    );
  } catch (error) {
    console.error('[Quota] Cancel flag update failed:', error);
    throw new QuotaUnavailableError();
  }

  await invalidateCachedEntitlement(userId);

  const row = Array.isArray(response) ? response[0] : response;
  return entitlementFromRow(row ?? null);
}

/** Downgrade the row to Free. The row and its period_end are kept for history. */
export async function clearEntitlement(userId: string): Promise<void> {
  if (!isDbConfigured()) throw new QuotaUnavailableError();
  try {
    await dbRpc<null>('clear_entitlement', { p_user: userId });
  } catch (error) {
    console.error('[Quota] Entitlement clear failed:', error);
    throw new QuotaUnavailableError();
  }
  await invalidateCachedEntitlement(userId);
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
