-- supabase/migrations/0001_init.sql
create table public.bids (
  id text primary key,                         -- bid_no || '-' || bid_ord
  bid_no text not null,
  bid_ord text not null default '000',
  title text not null,
  agency text not null,                        -- 공고기관
  demand_agency text,                          -- 수요기관
  work_type text,                              -- 일반용역 / 기술용역 ...
  is_sw boolean not null default false,
  contract_method text,                        -- raw 계약체결방법명
  award_method text,                           -- raw 낙찰방법명
  method text not null default 'other' check (method in ('negotiation','qualification','other')),
  est_price bigint, budget bigint, base_price bigint,
  lower_rate numeric(7,3),
  tech_ratio smallint, price_ratio smallint,
  local_gov boolean not null default false,
  posted_at timestamptz, question_at timestamptz, close_at timestamptz, open_at timestamptz,
  notice_kind text, changed_at timestamptz, change_reason text,
  urgent boolean not null default false,
  notice_url text,
  attachments jsonb not null default '[]'::jsonb,   -- [{name,url}]
  keywords text[] not null default '{}',
  summary text,
  scope text[] not null default '{}',
  requirements jsonb not null default '[]'::jsonb,  -- domain Requirement[]
  requirements_status text not null default 'pending'
    check (requirements_status in ('pending','api_only','extracted','failed','unsupported')),
  extraction_meta jsonb,                             -- {model, files, truncated, at, error}
  competition jsonb,                                 -- domain Competition (later, from 낙찰정보)
  raw jsonb not null default '{}'::jsonb,
  collected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index bids_close_at_idx on public.bids (close_at);
create index bids_pending_idx on public.bids (requirements_status) where requirements_status = 'pending';

create table public.prespecs (
  id text primary key,                         -- 사전규격등록번호
  title text not null,
  agency text not null,
  est_price bigint,
  posted_at timestamptz,
  opinion_close_at timestamptz,
  is_sw boolean not null default false,
  linked_bid_ids text[] not null default '{}',
  spec_urls jsonb not null default '[]'::jsonb,
  keywords text[] not null default '{}',
  raw jsonb not null default '{}'::jsonb,
  collected_at timestamptz not null default now()
);

create table public.collection_runs (
  id bigserial primary key,
  job text not null,                           -- 'collect' | 'extract'
  track text,
  window_from timestamptz, window_to timestamptz,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  fetched int not null default 0, kept int not null default 0, upserted int not null default 0,
  status text not null default 'running' check (status in ('running','ok','error')),
  error text
);

create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  profile jsonb not null,                      -- domain Profile
  updated_at timestamptz not null default now()
);

create table public.watchlist (
  user_id uuid not null references auth.users(id) on delete cascade,
  bid_id text not null references public.bids(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, bid_id)
);

alter table public.bids enable row level security;
alter table public.prespecs enable row level security;
alter table public.collection_runs enable row level security;
alter table public.profiles enable row level security;
alter table public.watchlist enable row level security;

-- Procurement notices are public information: everyone reads, only the server writes.
create policy "bids are public" on public.bids for select to anon, authenticated using (true);
create policy "prespecs are public" on public.prespecs for select to anon, authenticated using (true);
-- Each user reads and writes only their own rows.
create policy "own profile" on public.profiles for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own watchlist" on public.watchlist for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
-- collection_runs: no policies, service role only.

-- The project does not grant new tables to the Data API automatically.
grant usage on schema public to anon, authenticated, service_role;
grant select on public.bids, public.prespecs to anon, authenticated;
grant select, insert, update, delete on public.profiles, public.watchlist to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
