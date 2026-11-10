-- =============================================================================
-- 0001 — Entitlements and daily quota move to Postgres
--
-- Postgres becomes the system of record. Redis keeps a short-lived cache in
-- front of user_subscriptions. Run this once in the Supabase SQL Editor (or
-- `supabase db push`), before deploying the build that reads it.
--
-- Safe to re-run: every statement is guarded.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Current subscription state: exactly one row per user.
-- `plan` and `period_end` answer "is this user Pro right now?".
-- Billing history and provider webhooks arrive in a later migration.
-- -----------------------------------------------------------------------------
create table if not exists public.user_subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'pro')),
  status text not null default 'free'
    check (status in ('free', 'active', 'past_due', 'canceled', 'expired')),
  provider text check (provider in ('razorpay', 'paddle')),
  product text check (product in ('monthly', 'pass')),
  provider_subscription_id text,
  period_start timestamptz,
  period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists user_subscriptions_period_end
  on public.user_subscriptions (period_end)
  where plan = 'pro';

comment on table public.user_subscriptions is
  'Current plan per user. Postgres is authoritative; Redis caches this row for 5 minutes.';

-- -----------------------------------------------------------------------------
-- Daily free quota: one row per signed-in user per UTC day.
-- `companies` holds the distinct normalized company keys already counted, so a
-- repeat company on the same day stays free.
-- -----------------------------------------------------------------------------
create table if not exists public.user_daily_quota (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  used int not null default 0 check (used >= 0),
  companies text[] not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

create index if not exists user_daily_quota_day
  on public.user_daily_quota (day);

comment on table public.user_daily_quota is
  'Distinct-company quota ledger per UTC day. Enforced by charge_company().';

-- -----------------------------------------------------------------------------
-- Access control. The server uses the service_role key, which bypasses RLS.
-- No policies means anon/authenticated cannot read or write these tables even
-- if they reach PostgREST directly.
-- -----------------------------------------------------------------------------
alter table public.user_subscriptions enable row level security;
alter table public.user_daily_quota enable row level security;

revoke all on public.user_subscriptions from anon, authenticated;
revoke all on public.user_daily_quota from anon, authenticated;
grant select, insert, update, delete on public.user_subscriptions to service_role;
grant select, insert, update, delete on public.user_daily_quota to service_role;

-- -----------------------------------------------------------------------------
-- grant_pro: apply a paid period without losing a later end date.
--
-- Mirrors the previous Redis behaviour:
--   * period_end never moves backwards,
--   * a subscription id is kept only while provider + product are unchanged,
--   * the cancel flag is kept while provider + product are unchanged.
-- -----------------------------------------------------------------------------
create or replace function public.grant_pro(
  p_user uuid,
  p_provider text,
  p_product text,
  p_period_end timestamptz,
  p_subscription_id text default null,
  p_cancel_at_period_end boolean default null
) returns public.user_subscriptions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.user_subscriptions;
  v_same boolean;
  v_end timestamptz;
begin
  if p_user is null or p_provider is null or p_product is null or p_period_end is null then
    raise exception 'grant_pro: user, provider, product and period_end are required';
  end if;
  if p_product not in ('monthly', 'pass') then
    raise exception 'grant_pro: unknown product %', p_product;
  end if;

  insert into public.user_subscriptions (user_id)
  values (p_user)
  on conflict (user_id) do nothing;

  select * into v_row
    from public.user_subscriptions
   where user_id = p_user
   for update;

  v_same := v_row.plan = 'pro'
            and v_row.provider = p_provider
            and v_row.product = p_product;

  v_end := greatest(coalesce(v_row.period_end, p_period_end), p_period_end);

  update public.user_subscriptions
     set plan = 'pro',
         status = 'active',
         provider = p_provider,
         product = p_product,
         period_end = v_end,
         provider_subscription_id = case
           when p_subscription_id is not null then p_subscription_id
           when v_same then v_row.provider_subscription_id
           else null
         end,
         cancel_at_period_end = case
           when p_cancel_at_period_end is not null then p_cancel_at_period_end
           when v_same then v_row.cancel_at_period_end
           else false
         end,
         updated_at = now()
   where user_id = p_user
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.grant_pro(uuid, text, text, timestamptz, text, boolean)
  from public, anon, authenticated;
grant execute on function public.grant_pro(uuid, text, text, timestamptz, text, boolean)
  to service_role;

-- -----------------------------------------------------------------------------
-- end_pro_at: a cancellation keeps Pro until the paid period ends.
-- No-op when the user has no current Pro row.
-- -----------------------------------------------------------------------------
create or replace function public.end_pro_at(
  p_user uuid,
  p_period_end timestamptz
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.user_subscriptions
     set period_end = p_period_end,
         cancel_at_period_end = true,
         updated_at = now()
   where user_id = p_user
     and plan = 'pro';
end;
$$;

revoke all on function public.end_pro_at(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.end_pro_at(uuid, timestamptz) to service_role;

-- -----------------------------------------------------------------------------
-- mark_cancel_at_period_end: flag a recurring plan without shortening the
-- current period. Returns the updated row, or null when there is no Pro row.
-- -----------------------------------------------------------------------------
create or replace function public.mark_cancel_at_period_end(
  p_user uuid,
  p_subscription_id text default null
) returns public.user_subscriptions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.user_subscriptions;
begin
  update public.user_subscriptions
     set cancel_at_period_end = true,
         provider_subscription_id = coalesce(p_subscription_id, provider_subscription_id),
         updated_at = now()
   where user_id = p_user
     and plan = 'pro'
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.mark_cancel_at_period_end(uuid, text)
  from public, anon, authenticated;
grant execute on function public.mark_cancel_at_period_end(uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- clear_entitlement: drop to Free but keep the row (and its period_end) for
-- history. The row is never deleted here so a later audit can see the plan.
-- -----------------------------------------------------------------------------
create or replace function public.clear_entitlement(p_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.user_subscriptions
     set plan = 'free',
         status = 'expired',
         cancel_at_period_end = false,
         updated_at = now()
   where user_id = p_user;
end;
$$;

revoke all on function public.clear_entitlement(uuid) from public, anon, authenticated;
grant execute on function public.clear_entitlement(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- charge_company: reserve one distinct-company slot for a UTC day.
--
-- `for update` serialises two simultaneous lookups for the same user, so the
-- sixth distinct company cannot slip through. A company already counted today
-- returns allowed = true without spending another slot.
-- -----------------------------------------------------------------------------
create or replace function public.charge_company(
  p_user uuid,
  p_company text,
  p_limit int default 5
) returns table (allowed boolean, used int)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_used int;
  v_companies text[];
begin
  if p_user is null or p_company is null or btrim(p_company) = '' then
    raise exception 'charge_company: user and company are required';
  end if;
  if p_limit is null or p_limit <= 0 then
    raise exception 'charge_company: limit must be positive';
  end if;

  insert into public.user_daily_quota (user_id, day)
  values (p_user, v_day)
  on conflict (user_id, day) do nothing;

  select q.used, q.companies into v_used, v_companies
    from public.user_daily_quota q
   where q.user_id = p_user and q.day = v_day
   for update;

  if p_company = any (v_companies) then
    return query select true, v_used;
    return;
  end if;

  if v_used >= p_limit then
    return query select false, v_used;
    return;
  end if;

  update public.user_daily_quota q
     set used = q.used + 1,
         companies = array_append(q.companies, p_company),
         updated_at = now()
   where q.user_id = p_user and q.day = v_day;

  return query select true, v_used + 1;
end;
$$;

revoke all on function public.charge_company(uuid, text, int) from public, anon, authenticated;
grant execute on function public.charge_company(uuid, text, int) to service_role;

-- Ask PostgREST to pick up the new tables and functions without a restart.
notify pgrst, 'reload schema';
