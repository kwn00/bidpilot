-- supabase/migrations/0004_feed_jobs_limits.sql
-- Fixes from the review of the first full build. Apply after 0001-0003.
-- Every statement can be re-run safely.

-- 1. The current 차수 of every open 공고번호 ------------------------------------------------
-- 나라장터 publishes a 변경공고 or 취소공고 as a new 차수 (bid_ord) of the same
-- 공고번호, and the collector stores every 차수 as its own row. This view keeps
-- the latest 차수 of each 공고번호 that has at least one 차수 closing no earlier
-- than one day ago. The latest 차수 is kept even when its own close_at is null
-- or it is a 취소공고, so callers filter on close_at and `cancelled` AFTER the
-- 차수 is chosen and a cancelled notice cannot live on through an earlier 차수.
-- security_invoker: the caller's row level security applies (bids are public).
create or replace view public.bids_current
with (security_invoker = true) as
select distinct on (b.bid_no)
  b.*,
  (coalesce(b.notice_kind, '') like '%취소%') as cancelled
from public.bids as b
where b.bid_no in (
  select o.bid_no from public.bids as o
  where o.close_at >= now() - interval '1 day'
)
order by
  b.bid_no,
  case when b.bid_ord ~ '^[0-9]+$' then b.bid_ord::integer end desc nulls last,
  b.bid_ord desc;

revoke all on public.bids_current from anon, authenticated;
grant select on public.bids_current to anon, authenticated, service_role;

-- 2. Indexes -------------------------------------------------------------------------------
-- The collector never writes 'pending'; the extraction queue reads api_only rows by deadline.
drop index if exists public.bids_pending_idx;
create index if not exists bids_bid_no_ord_idx on public.bids (bid_no, bid_ord);
create index if not exists bids_posted_at_idx on public.bids (posted_at);
create index if not exists bids_extract_queue_idx on public.bids (close_at)
  where requirements_status in ('pending', 'api_only', 'failed');

-- 3. Job runs: a 'warning' status and one claim per scheduled execution --------------------
-- 'warning': the run finished but its result looks wrong (for example a weekday
-- run that fetched no notices at all). last_collected_at() still counts only 'ok'.
alter table public.collection_runs drop constraint if exists collection_runs_status_check;
alter table public.collection_runs
  add constraint collection_runs_status_check check (status in ('running', 'ok', 'warning', 'error'));

-- At most one 'running' row per (job, track): two runs of the same job that
-- start together (a manual run during a scheduled one, or a backlog of
-- occurrences delivered after an outage) cannot both start. The second
-- insert fails with unique_violation (23505) and that run stops. A row left
-- 'running' by a killed run is closed as 'error' by the next run first.
-- Closes rows stuck in 'running' before the index is built, so it can be created.
update public.collection_runs
  set status = 'error', finished_at = coalesce(finished_at, now()),
      error = coalesce(error, '시간 초과로 중단됨')
  where status = 'running' and started_at < now() - interval '10 minutes';
create unique index if not exists collection_runs_one_running_idx
  on public.collection_runs (job, coalesce(track, ''))
  where status = 'running';

-- Vercel Schedules can deliver the same occurrence more than once. A job
-- inserts (job, execution_id) here before doing any work and stops when the
-- row already exists. Service role only (RLS on, no policies).
create table if not exists public.job_claims (
  job text not null,
  execution_id text not null,
  schedule_name text,
  claimed_at timestamptz not null default now(),
  primary key (job, execution_id)
);
alter table public.job_claims enable row level security;
revoke all on public.job_claims from anon, authenticated;
grant select, insert, update, delete on public.job_claims to service_role;
create index if not exists job_claims_claimed_at_idx on public.job_claims (claimed_at);

-- 4. A service-wide daily cap for the Claude writing routes --------------------------------
-- 0003 limits each user per day, but anyone can sign up. p_global_limit caps
-- the calls of all users together for the day. Returns the user's new count,
-- null when the user's limit is reached, or -1 when the service-wide cap is
-- reached (nothing is counted in either case). The advisory lock serializes
-- concurrent calls for the same day so the sum check cannot be raced.
drop function if exists public.consume_ai_call(uuid, date, integer);
create or replace function public.consume_ai_call(
  p_user uuid,
  p_day date,
  p_limit integer,
  p_global_limit integer default null
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  used integer;
  total integer;
begin
  if p_limit is null or p_limit < 1 then
    return null;
  end if;
  if p_global_limit is not null then
    perform pg_advisory_xact_lock(hashtextextended('bidpilot.ai_usage.' || p_day::text, 0));
    select coalesce(sum(u.calls), 0) into total from public.ai_usage as u where u.day = p_day;
    if total >= p_global_limit then
      return -1;
    end if;
  end if;
  insert into public.ai_usage as u (user_id, day, calls, updated_at)
  values (p_user, p_day, 1, now())
  on conflict (user_id, day) do update
    set calls = u.calls + 1, updated_at = now()
    where u.calls < p_limit
  returning u.calls into used;
  return used;
end;
$$;

revoke all on function public.consume_ai_call(uuid, date, integer, integer) from public;
revoke all on function public.consume_ai_call(uuid, date, integer, integer) from anon, authenticated;
grant execute on function public.consume_ai_call(uuid, date, integer, integer) to service_role;

-- 5. Retention: drop the raw API payload of long-closed notices ---------------------------
-- bids.raw and prespecs.raw hold the whole OpenAPI item; no page reads it and
-- the collector only needs it while a notice is open. Returns how many rows
-- were cleared. Service role only; the collector calls it once a day.
create or replace function public.prune_closed_raw(p_days integer default 90)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n_bids integer;
  n_prespecs integer;
begin
  if p_days is null or p_days < 30 then
    p_days := 30;
  end if;
  update public.bids set raw = '{}'::jsonb
  where close_at < now() - make_interval(days => p_days) and raw <> '{}'::jsonb;
  get diagnostics n_bids = row_count;
  update public.prespecs set raw = '{}'::jsonb
  where opinion_close_at < now() - make_interval(days => p_days) and raw <> '{}'::jsonb;
  get diagnostics n_prespecs = row_count;
  delete from public.job_claims where claimed_at < now() - interval '30 days';
  return n_bids + n_prespecs;
end;
$$;

revoke all on function public.prune_closed_raw(integer) from public;
revoke all on function public.prune_closed_raw(integer) from anon, authenticated;
grant execute on function public.prune_closed_raw(integer) to service_role;
