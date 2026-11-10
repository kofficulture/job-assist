# Supabase storage

Postgres is the system of record for plan state, the daily quota, result
snapshots, and usage events. Redis only caches the plan row and recent results.
See the **Storage** section in the root `README.md` for the runtime behaviour.

## Apply the migrations

Run these in order in the Supabase **SQL Editor**:

1. `migrations/0001_entitlements_and_quota.sql` — plans and the daily quota.
2. `migrations/0002_events_and_snapshots.sql` — snapshots, search/job/account events.

Run script 0002 only after 0001 has succeeded. Both end with
`notify pgrst, 'reload schema'`, so PostgREST picks up the new tables and
functions without a restart, and both are safe to re-run.

### What 0001 creates

| Object | Kind | Purpose |
|---|---|---|
| `public.user_subscriptions` | table | Current plan per user, one row |
| `public.user_daily_quota` | table | Distinct-company count per user per UTC day |
| `public.grant_pro(...)` | function | Apply a paid period without moving `period_end` backwards |
| `public.end_pro_at(...)` | function | Cancel at period end |
| `public.mark_cancel_at_period_end(...)` | function | Set the cancel flag |
| `public.clear_entitlement(...)` | function | Downgrade to Free, keep history |
| `public.charge_company(...)` | function | Atomic 5-distinct-companies-per-day check |

### What 0002 creates

| Object | Kind | Purpose |
|---|---|---|
| `public.companies` | table | One identity per company name |
| `public.company_snapshots` | table | Append-only result payloads, keyed by content hash |
| `public.company_rating_snapshots` | table | Per-source rating rows for a snapshot |
| `public.job_portals` | table | Portal dimension (`linkedin`, later others) |
| `public.rating_sources` | table | Rating-source dimension (`ambitionbox`, `glassdoor`) |
| `public.job_views` | table | Portal-agnostic job listing views |
| `public.search_events` | table | One row per completed company lookup (no typeahead) |
| `public.account_events` | table | Billing and account audit trail |

Snapshots are immutable: a refetch with the same content reuses the row via
`(company_key, country_code, payload_hash)` and only moves `last_verified_at`.
A snapshot verified within 14 days also acts as an L2 cache behind Redis.

Every table has RLS enabled with no policies, and all privileges are revoked
from `anon` / `authenticated`. Only `service_role` can read or write them.

## Backfill existing plans

After the migration, copy every `entitlement:v1:*` key from Redis into Postgres:

```bash
cd backend
node scripts/backfill-entitlements.mjs --dry-run
node scripts/backfill-entitlements.mjs
```

The script calls `grant_pro` for each Pro record and deletes the Redis key only
after the write succeeds. Re-running is safe.

## Verify

```sql
-- The tables exist and are protected:
select tablename, rowsecurity
  from pg_tables
 where schemaname = 'public'
   and tablename in (
     'user_subscriptions', 'user_daily_quota',
     'companies', 'company_snapshots', 'company_rating_snapshots',
     'job_views', 'search_events', 'account_events'
   );

-- After the backfill:
select user_id, plan, product, period_end, cancel_at_period_end
  from public.user_subscriptions;

-- After a lookup in the extension:
select company, entry_point, served_from, plan, latency_ms, occurred_at
  from public.search_events
 order by occurred_at desc
 limit 5;
```

From the app, `GET /api/account` should return the same plan as before the
migration. A Pro user should keep Pro, and a sixth distinct company in one UTC
day should still return `429 daily_quota`.

## Dashboard checklist

1. **Authentication → Sign In / Providers**: keep Google on. Turn **Email** off
   if the product is Google-only.
2. **Authentication → Sign In / Providers → Anonymous sign-ins**: keep off.
3. **Project Settings → API Keys**: the backend uses the **secret**
   (`service_role`) key as `SUPABASE_SECRET_KEY`. It must never be prefixed
   `NEXT_PUBLIC_` or shipped to the extension.
4. **Database → Backups**: enable daily backups (PITR on paid plans).
5. **Upstash → Settings → Max Memory Policy**: `allkeys-lru`; every key written
   by the app has a TTL.

## Rollback

The app reads Postgres first, so a rollback means reverting the code, not the
data. The old Redis keys were deleted by the backfill, but `user_subscriptions`
still holds the same values; a one-off script can recreate
`entitlement:v1:<user>` from that table if needed.
