-- supabase/migrations/0003_ai_usage.sql
-- Per-user daily limit for the Claude writing routes (/api/ai/draft, /api/ai/memo).
-- Those routes spend the owner's Anthropic credit, so each signed-in user gets
-- a fixed number of calls per Asia/Seoul calendar day. An in-memory counter
-- would reset on every new function instance, so the count lives here.
--
-- Writes go only through consume_ai_call(), which only the service role may
-- execute (the route calls it with SUPABASE_SECRET_KEY). Users can read their
-- own rows, never change them.

create table if not exists public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,                           -- Asia/Seoul calendar day
  calls integer not null default 0 check (calls >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

alter table public.ai_usage enable row level security;

drop policy if exists "own ai usage" on public.ai_usage;
create policy "own ai usage" on public.ai_usage for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.ai_usage from anon, authenticated;
grant select on public.ai_usage to authenticated;
grant select, insert, update, delete on public.ai_usage to service_role;

-- Count one call for (user, day) unless the day's count already reached p_limit.
-- Returns the new count, or null when the limit was reached (nothing changed).
-- Atomic under concurrent calls: the conditional upsert takes the row lock.
create or replace function public.consume_ai_call(p_user uuid, p_day date, p_limit integer)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  used integer;
begin
  if p_limit is null or p_limit < 1 then
    return null;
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

revoke all on function public.consume_ai_call(uuid, date, integer) from public;
revoke all on function public.consume_ai_call(uuid, date, integer) from anon, authenticated;
grant execute on function public.consume_ai_call(uuid, date, integer) to service_role;

-- Rows older than a few days are never read again; keep the table small.
create index if not exists ai_usage_day_idx on public.ai_usage (day);
