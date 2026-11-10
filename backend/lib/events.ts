/**
 * Append-only event logging.
 *
 * Every function is best-effort: a logging failure must never fail the lookup,
 * the webhook, or the account request. Errors are reported to the server log and
 * swallowed.
 */

import { randomUUID } from 'node:crypto';
import { DbError, dbInsert, isDbConfigured } from './db';
import { companyKey } from './company-key';

export type Plan = 'free' | 'pro';
export type ServedFrom = 'redis' | 'postgres_snapshot' | 'fresh';
export type EntryPoint = 'manual_search' | 'job_context' | 'recent_company';

export const ENTRY_POINTS: EntryPoint[] = ['manual_search', 'job_context', 'recent_company'];

export interface SearchEventInput {
  userId: string;
  company: string;
  companyKey: string;
  query?: string | null;
  countryCode?: string | null;
  entryPoint: EntryPoint;
  jobViewId?: string | null;
  snapshotId?: string | null;
  companyId?: string | null;
  servedFrom: ServedFrom;
  plan: Plan;
  quotaUsed?: number | null;
  latencyMs?: number | null;
  occurredAt?: string;
}

export async function logSearchEvent(input: SearchEventInput): Promise<void> {
  if (!isDbConfigured()) return;

  const row: Record<string, unknown> = {
    event_id: randomUUID(),
    user_id: input.userId,
    company_id: input.companyId ?? null,
    company: input.company,
    company_key: input.companyKey,
    query: input.query ?? null,
    country_code: input.countryCode || null,
    entry_point: input.entryPoint,
    job_view_id: input.jobViewId ?? null,
    result_snapshot_id: input.snapshotId ?? null,
    served_from: input.servedFrom,
    plan: input.plan,
    quota_used: input.quotaUsed ?? null,
    latency_ms: input.latencyMs ?? null,
    occurred_at: input.occurredAt ?? new Date().toISOString()
  };

  try {
    await dbInsert('search_events', row, { returnRows: false });
  } catch (error) {
    // A stale or foreign reference must not drop the search event itself.
    if (error instanceof DbError && error.code === '23503') {
      try {
        await dbInsert(
          'search_events',
          {
            ...row,
            job_view_id: null,
            result_snapshot_id: null,
            company_id: null,
            metadata: { reference_retry: true }
          },
          { returnRows: false }
        );
        return;
      } catch (retryError) {
        console.error('[Events] Search event retry failed:', retryError);
        return;
      }
    }
    console.error('[Events] Search event failed:', error);
  }
}

export interface AccountEventInput {
  userId: string;
  eventType: string;
  /** Deterministic id makes a replayed webhook a no-op. */
  eventId?: string;
  provider?: string | null;
  product?: string | null;
  subscriptionId?: string | null;
  /** Unix milliseconds. */
  periodEnd?: number | null;
  properties?: Record<string, unknown>;
  occurredAt?: string;
}

export async function logAccountEvent(input: AccountEventInput): Promise<void> {
  if (!isDbConfigured()) return;

  const periodEnd =
    typeof input.periodEnd === 'number' && Number.isFinite(input.periodEnd)
      ? new Date(input.periodEnd).toISOString()
      : null;

  try {
    await dbInsert(
      'account_events',
      {
        event_id: input.eventId || randomUUID(),
        user_id: input.userId,
        event_type: input.eventType,
        provider: input.provider ?? null,
        product: input.product ?? null,
        provider_subscription_id: input.subscriptionId ?? null,
        period_end: periodEnd,
        properties: input.properties ?? {},
        occurred_at: input.occurredAt ?? new Date().toISOString()
      },
      { onConflict: 'event_id', ignoreDuplicates: true, returnRows: false }
    );
  } catch (error) {
    console.error('[Events] Account event failed:', error);
  }
}

export interface JobViewInput {
  clientEventId: string;
  portal: string;
  portalJobId?: string | null;
  company?: string | null;
  jobTitle?: string | null;
  location?: string | null;
  viewKind: string;
  surface: string;
  sessionId?: string | null;
  dwellMs?: number | null;
  visibleRatio?: number | null;
  occurredAt: string;
  metadata?: Record<string, unknown>;
}

export interface StoredJobView {
  clientEventId: string;
  id: string;
}

/** Insert a batch of job views, deduplicated by `client_event_id`. */
export async function logJobViews(userId: string, views: JobViewInput[]): Promise<StoredJobView[]> {
  if (!views.length || !isDbConfigured()) return [];

  const rows = views.map((view) => ({
    user_id: userId,
    portal: view.portal,
    portal_job_id: view.portalJobId ?? null,
    company: view.company ?? null,
    company_key: view.company ? companyKey(view.company) : null,
    job_title: view.jobTitle ?? null,
    location: view.location ?? null,
    view_kind: view.viewKind,
    surface: view.surface,
    session_id: view.sessionId ?? null,
    dwell_ms: view.dwellMs ?? null,
    visible_ratio: view.visibleRatio ?? null,
    client_event_id: view.clientEventId,
    metadata: view.metadata ?? {},
    occurred_at: view.occurredAt
  }));

  const toStored = (inserted: { id: string; client_event_id: string }[]): StoredJobView[] =>
    inserted.map((row) => ({ clientEventId: row.client_event_id, id: row.id }));

  try {
    const inserted = await dbInsert<{ id: string; client_event_id: string }>('job_views', rows, {
      onConflict: 'client_event_id',
      ignoreDuplicates: true
    });
    return toStored(inserted);
  } catch (error) {
    // A second impression of the same job in one session breaks a partial unique
    // index that `on_conflict=client_event_id` does not cover. Retry row by row
    // so one duplicate cannot drop the rest of the batch.
    console.error('[Events] Job view batch failed, retrying individually:', error);
  }

  const stored: StoredJobView[] = [];
  for (const row of rows) {
    try {
      const inserted = await dbInsert<{ id: string; client_event_id: string }>('job_views', row, {
        onConflict: 'client_event_id',
        ignoreDuplicates: true
      });
      stored.push(...toStored(inserted));
    } catch (error) {
      if (!(error instanceof DbError && error.code === '23505')) {
        console.error('[Events] Job view insert failed:', error);
      }
    }
  }
  return stored;
}
