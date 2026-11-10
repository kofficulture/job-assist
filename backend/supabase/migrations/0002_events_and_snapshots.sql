-- =============================================================================
-- 0002 — Usage logging and company snapshots
--
-- Three event streams and the result snapshots they point at:
--   search_events     one row per completed company lookup (no typeahead)
--   job_views         one row per job listing view, portal-agnostic
--   account_events    billing/account audit trail
--
-- Result data is stored append-only in company_snapshots, with one row per
-- rating source in company_rating_snapshots. A search event points at the
-- snapshot the user actually saw.
--
-- Safe to re-run: every statement is guarded.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Dimensions
-- -----------------------------------------------------------------------------
create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  canonical_name text not null,
  company_key text not null unique,
  wikidata_id text unique,
  domain text,
  country_code text,
  aliases text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists companies_touch_updated_at on public.companies;
create trigger companies_touch_updated_at
  before update on public.companies
  for each row execute function public.touch_updated_at();

create table if not exists public.job_portals (
  code text primary key,
  name text not null
);

insert into public.job_portals (code, name)
values ('linkedin', 'LinkedIn')
on conflict (code) do nothing;

create table if not exists public.rating_sources (
  code text primary key,
  name text not null
);

insert into public.rating_sources (code, name)
values ('ambitionbox', 'AmbitionBox'), ('glassdoor', 'Glassdoor')
on conflict (code) do nothing;

-- -----------------------------------------------------------------------------
-- Result snapshots: append-only. A refetch with identical content reuses the
-- row and only moves last_verified_at; different content creates a new row.
-- -----------------------------------------------------------------------------
create table if not exists public.company_snapshots (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies (id) on delete set null,
  company_key text not null,
  company_name text not null,
  country_code text not null default '',
  layoff_status text,
  layoff_summary text,
  payload jsonb not null default '{}'::jsonb,
  payload_hash text not null,
  captured_at timestamptz not null,
  last_verified_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (company_key, country_code, payload_hash)
);

create index if not exists company_snapshots_fresh
  on public.company_snapshots (company_key, country_code, last_verified_at desc);

create table if not exists public.company_rating_snapshots (
  snapshot_id uuid not null references public.company_snapshots (id) on delete cascade,
  source text not null references public.rating_sources (code),
  rating numeric(3, 1),
  review_count int,
  source_url text,
  primary key (snapshot_id, source)
);

-- -----------------------------------------------------------------------------
-- Job views. Portal-agnostic: another portal is a row in job_portals.
-- -----------------------------------------------------------------------------
create table if not exists public.job_views (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  portal text not null references public.job_portals (code),
  portal_job_id text,
  job_url_hash text,
  company_id uuid references public.companies (id) on delete set null,
  company text,
  company_key text,
  job_title text,
  location text,
  view_kind text not null default 'detail',   -- impression | detail | apply_click
  surface text not null default 'side_panel',  -- feed | side_panel | job_page
  session_id text,
  dwell_ms int,
  visible_ratio numeric(3, 2),
  client_event_id uuid not null unique,
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now()
);

create index if not exists job_views_user_time
  on public.job_views (user_id, occurred_at desc);
create index if not exists job_views_portal_job
  on public.job_views (portal, portal_job_id);

-- One impression per job per browser session. Detail views may repeat.
create unique index if not exists job_impressions_session_dedupe
  on public.job_views (user_id, session_id, portal, portal_job_id)
  where view_kind = 'impression'
    and portal_job_id is not null
    and session_id is not null;

-- -----------------------------------------------------------------------------
-- Completed searches. Typeahead is never logged.
-- -----------------------------------------------------------------------------
create table if not exists public.search_events (
  id bigint generated always as identity primary key,
  event_id uuid not null default gen_random_uuid() unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  company_id uuid references public.companies (id) on delete set null,
  company text not null,
  company_key text not null,
  query text,
  country_code text,
  entry_point text not null default 'manual_search', -- manual_search | job_context | recent_company
  job_view_id uuid references public.job_views (id) on delete set null,
  result_snapshot_id uuid references public.company_snapshots (id) on delete set null,
  served_from text not null default 'fresh'
    check (served_from in ('redis', 'postgres_snapshot', 'fresh')),
  plan text not null default 'free',
  quota_used int,
  latency_ms int,
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

create index if not exists search_events_user_time
  on public.search_events (user_id, occurred_at desc);
create index if not exists search_events_company_time
  on public.search_events (company_key, occurred_at desc);

-- -----------------------------------------------------------------------------
-- Product-level account audit. billing_events (provider payloads) arrives in a
-- later migration; this table records what the product did.
-- -----------------------------------------------------------------------------
create table if not exists public.account_events (
  id bigint generated always as identity primary key,
  event_id text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  event_type text not null,
  provider text,
  product text,
  provider_subscription_id text,
  period_end timestamptz,
  properties jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

create index if not exists account_events_user_time
  on public.account_events (user_id, occurred_at desc);
create index if not exists account_events_type_time
  on public.account_events (event_type, occurred_at desc);

-- -----------------------------------------------------------------------------
-- Access control. Server writes use service_role, which bypasses RLS.
-- -----------------------------------------------------------------------------
alter table public.companies enable row level security;
alter table public.job_portals enable row level security;
alter table public.rating_sources enable row level security;
alter table public.company_snapshots enable row level security;
alter table public.company_rating_snapshots enable row level security;
alter table public.job_views enable row level security;
alter table public.search_events enable row level security;
alter table public.account_events enable row level security;

revoke all on public.companies from anon, authenticated;
revoke all on public.job_portals from anon, authenticated;
revoke all on public.rating_sources from anon, authenticated;
revoke all on public.company_snapshots from anon, authenticated;
revoke all on public.company_rating_snapshots from anon, authenticated;
revoke all on public.job_views from anon, authenticated;
revoke all on public.search_events from anon, authenticated;
revoke all on public.account_events from anon, authenticated;

grant select, insert, update, delete on public.companies to service_role;
grant select, insert, update, delete on public.job_portals to service_role;
grant select, insert, update, delete on public.rating_sources to service_role;
grant select, insert, update, delete on public.company_snapshots to service_role;
grant select, insert, update, delete on public.company_rating_snapshots to service_role;
grant select, insert, update, delete on public.job_views to service_role;
grant select, insert, update, delete on public.search_events to service_role;
grant select, insert, update, delete on public.account_events to service_role;

grant usage, select on all sequences in schema public to service_role;

notify pgrst, 'reload schema';
