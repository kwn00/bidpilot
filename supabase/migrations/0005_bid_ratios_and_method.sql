-- supabase/migrations/0005_bid_ratios_and_method.sql
-- Data fix for notices collected before the collector read the 기술·가격 배점 and
-- before it told 적격심사 apart from other award methods that say "적격".
-- Apply after 0001-0004. No schema change. Every statement can be re-run safely:
-- each touches only rows it has not fixed yet. updated_at is left alone so the
-- extraction job's write check (lib/extract/job.ts) is not disturbed.

-- 1. 기술·가격 배점 from the stored list item -------------------------------------------
-- raw->'item' keeps the list response: techAbltEvlRt / bidPrceEvlRt ("" when the
-- notice has none). The pair is filled only when both are whole percents 0..100
-- ("90", "90.0") that sum to 100, the rule of scoreRatios() in lib/g2b/normalize.ts.
-- The CASE guards the casts, so text such as "" never reaches ::numeric.
-- Rows whose raw was already pruned (prune_closed_raw, 0004) stay as they are.
with item as (
  select
    b.id,
    case when btrim(b.raw->'item'->>'techAbltEvlRt') ~ '^[0-9]{1,3}(\.0+)?$'
      then btrim(b.raw->'item'->>'techAbltEvlRt')::numeric end as tech,
    case when btrim(b.raw->'item'->>'bidPrceEvlRt') ~ '^[0-9]{1,3}(\.0+)?$'
      then btrim(b.raw->'item'->>'bidPrceEvlRt')::numeric end as price
  from public.bids as b
  where b.tech_ratio is null and b.price_ratio is null
)
update public.bids as b
set tech_ratio = i.tech::smallint,
    price_ratio = i.price::smallint
from item as i
where b.id = i.id
  and i.tech between 0 and 100
  and i.price between 0 and 100
  and i.tech + i.price = 100;

-- 2. 적격심사 only when the notice says 적격심사 --------------------------------------------
-- The collector used to classify any text with "적격" as qualification, so
-- "규격가격동시입찰-제안적격자 중 예가 내 최저가 투찰자" (no 낙찰하한율) got the 적격심사
-- calculator. contractMethod() in lib/g2b/normalize.ts now needs "적격심사" (협상 first).
-- 'other' is allowed by the method check constraint (0001_init.sql).
update public.bids
set method = 'other'
where method = 'qualification'
  and coalesce(contract_method, '') not like '%적격심사%'
  and coalesce(award_method, '') not like '%적격심사%'
  and coalesce(contract_method, '') not like '%협상%'
  and coalesce(award_method, '') not like '%협상%';
