// 기초금액 for open 적격심사 SW notices, one step of the collect run (collect.ts).
//
// 나라장터 publishes the 기초금액 through its own operation (spec.ts
// OPS.bidBasisAmountServc), usually some days after the notice and before the
// close. Until it is stored, the price tools assume 추정가격 × 1.1 and say so
// (lib/domain/pricing.ts assumedBasePrice).
//
// - Candidates: the latest 차수 (bids_current) of every SW notice that is not
//   cancelled, is 적격심사 (method = qualification), still open and has no
//   base_price; earliest close first, at most BASE_PRICE_LOOKUP_CAP per run.
//   Notices whose 기초금액 is not published yet are asked again next run.
// - One request per 공고번호 (inqryDiv=2, bidNtceNo; the 차수 is not sent [S8]).
//   The row of the same 차수 is used; failing that, the amount when every row
//   of the 공고번호 agrees on one.
// - The write sets base_price only, only where it is still null, and leaves
//   updated_at alone: an extraction in flight is not voided by it.
// - Stops on a quota, key or deadline error, or when the caller says so.

import type { AdminClient } from "../supabase/admin";
import type { G2bClient } from "./client";
import { G2bDeadlineError, G2bKeyError, G2bQuotaError, redactSecret, type G2bItem } from "./envelope";
import { amountField, field } from "./normalize";
import { BASE_PRICE_LOOKUP_CAP, BASIS_FIELDS, BID_SERVICE, INQRY_DIV, OPS } from "./spec";

export type BasePriceMode = "per-notice" | "failed" | "skipped";

export interface BasePriceResult {
  mode: BasePriceMode;
  /** Notices asked about. */
  tried: number;
  /** Notices whose base_price was written. */
  filled: number;
  /** First error, redacted, if any. */
  warning?: string;
}

interface Candidate {
  id: string;
  bid_no: string;
  bid_ord: string;
}

const CANDIDATE_COLUMNS = "id,bid_no,bid_ord";

const stops = (err: unknown) => err instanceof G2bQuotaError || err instanceof G2bKeyError || err instanceof G2bDeadlineError;

const text = (err: unknown, secret: string) => redactSecret(err instanceof Error ? err.message : String(err), secret).slice(0, 300);

/**
 * The 기초금액 for 차수 `ord` among a 공고번호's rows: that 차수's amount, else the one
 * amount every row agrees on, else null.
 */
export function basePriceFor(rows: G2bItem[], no: string, ord: string): number | null {
  const mine = rows.filter((r) => field(r, BASIS_FIELDS.no) === no);
  const own = mine.filter((r) => field(r, BASIS_FIELDS.ord) === ord).map((r) => amountField(r, BASIS_FIELDS.amount));
  const ownAmount = own.find((a): a is number => a !== null);
  if (ownAmount !== undefined) return ownAmount;
  const amounts = new Set(mine.map((r) => amountField(r, BASIS_FIELDS.amount)).filter((a): a is number => a !== null));
  return amounts.size === 1 ? [...amounts][0] : null;
}

async function readCandidates(db: AdminClient, now: Date, limit: number): Promise<Candidate[]> {
  const { data, error } = await db
    .from("bids_current")
    .select(CANDIDATE_COLUMNS)
    .eq("is_sw", true)
    .eq("cancelled", false)
    .eq("method", "qualification")
    .is("base_price", null)
    .gte("close_at", now.toISOString())
    .order("close_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(limit);
  if (error) throw new Error(`기초금액 후보 조회 실패: ${error.message}`);
  return (data ?? []) as Candidate[];
}

async function mapLimit<T>(list: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < list.length) await fn(list[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
}

export async function fillBasePrices(opts: {
  db: AdminClient;
  client: G2bClient;
  now: Date;
  secret: string;
  stopEarly: () => boolean;
  log: (line: string) => void;
  cap?: number;
}): Promise<BasePriceResult> {
  const { db, client, now, secret, stopEarly, log } = opts;
  const cap = opts.cap ?? BASE_PRICE_LOOKUP_CAP;
  let candidates: Candidate[];
  try {
    candidates = await readCandidates(db, now, cap);
  } catch (err) {
    const warning = text(err, secret);
    log(`[collect] ${warning}`);
    return { mode: "failed", tried: 0, filled: 0, warning };
  }
  if (candidates.length === 0) return { mode: "skipped", tried: 0, filled: 0 };

  let stop = false;
  let tried = 0;
  let failures = 0;
  let filled = 0;
  let warning: string | undefined;
  await mapLimit(candidates, 4, async (c) => {
    if (stop || stopEarly()) return;
    tried++;
    let amount: number | null;
    try {
      const r = await client.list(BID_SERVICE, OPS.bidBasisAmountServc, { inqryDiv: INQRY_DIV.byNumber, bidNtceNo: c.bid_no }, { maxPages: 1 });
      amount = basePriceFor(r.items, c.bid_no, c.bid_ord);
    } catch (err) {
      failures++;
      if (stops(err)) stop = true;
      warning ??= `${OPS.bidBasisAmountServc} 개별 조회 실패: ${text(err, secret)}`;
      return;
    }
    if (amount === null) return;
    const { error } = await db.from("bids").update({ base_price: amount }).eq("id", c.id).is("base_price", null);
    if (error) {
      warning ??= `기초금액 저장 실패: ${error.message}`;
      return;
    }
    filled++;
  });
  if (warning) log(`[collect] ${warning}`);
  if (tried === 0) return { mode: "skipped", tried, filled, warning };
  return { mode: failures === tried ? "failed" : "per-notice", tried, filled, warning };
}
