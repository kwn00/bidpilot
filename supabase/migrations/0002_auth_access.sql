-- supabase/migrations/0002_auth_access.sql
-- Fixes and additions from the auth / data-access review of 0001_init.sql.
-- 0001 stays as applied. Every statement here can be re-run safely.

-- 1. Explicit table privileges ---------------------------------------------------
-- 0001 grants exactly what the app needs, but anything the project's default
-- privileges granted on top (older Supabase projects grant ALL on new public
-- tables to anon and authenticated) would stay. RLS hides rows from SELECT,
-- INSERT, UPDATE and DELETE, but not from TRUNCATE, and it does not cover
-- REFERENCES or TRIGGER. Reset to the intended set.
revoke all on public.bids, public.prespecs, public.collection_runs, public.profiles, public.watchlist
  from anon, authenticated;
grant select on public.bids, public.prespecs to anon, authenticated;
grant select, insert, update, delete on public.profiles, public.watchlist to authenticated;
revoke all on sequence public.collection_runs_id_seq from anon, authenticated;

-- 2. Last successful collection time, readable without the secret key --------------
-- collection_runs has RLS on and no policies (service role only), and should
-- stay that way: it holds error text and run windows. The footer only needs one
-- timestamp, so this function returns just that. SECURITY DEFINER runs it as the
-- table owner; the body is fixed, takes no input, and search_path is pinned.
-- (The Supabase linter lists anon-executable SECURITY DEFINER functions for
-- review; this one is intentional.)
create or replace function public.last_collected_at()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select max(r.finished_at)
  from public.collection_runs as r
  where r.job = 'collect' and r.status = 'ok';
$$;

revoke all on function public.last_collected_at() from public;
grant execute on function public.last_collected_at() to anon, authenticated, service_role;

create index if not exists collection_runs_collect_ok_idx
  on public.collection_runs (finished_at)
  where job = 'collect' and status = 'ok';

-- 3. Bound what a user can store in their own profile row --------------------------
-- The server action validates the shape and sizes, but the publishable key is
-- public, so a signed-in user can also write their row through the Data API
-- directly. Cap it at 256 KiB of JSON (the action's limits stay well below).
alter table public.profiles drop constraint if exists profiles_profile_shape;
alter table public.profiles
  add constraint profiles_profile_shape
  check (jsonb_typeof(profile) = 'object' and octet_length(profile::text) <= 262144);

-- 4. Indexes for the app's reads -------------------------------------------------------
-- Deleting a bid cascades to watchlist by bid_id; the primary key leads with user_id.
create index if not exists watchlist_bid_id_idx on public.watchlist (bid_id);
-- 사전규격 list: opinion_close_at >= now() - 1 day.
create index if not exists prespecs_opinion_close_at_idx on public.prespecs (opinion_close_at);
