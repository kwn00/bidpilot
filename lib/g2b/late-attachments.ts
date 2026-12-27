// Attachments that appear after the notice, one step of the collect run (collect.ts).
//
// The notice lists cover the last 48 hours. A notice stored without any
// attachment is therefore never read again once it is older than that, unless
// the agency files a change, and files added later would go unseen. This step
// asks 나라장터 again, by 공고번호, while such a notice is still open.
//
// In practice almost all of them are 전자시담: the agency negotiates with a
// supplier it named and attaches nothing, so most lookups find nothing. As of
// 2026-12-27 all 414 stored, not cancelled SW notices without attachments were
// 전자시담, and no 전자입찰 or 직찰 notice was.
//
// - Candidates: the latest 차수 (bids_current) of every SW notice that is not
//   cancelled, still open, whose extraction ended without a result (failed or
//   unsupported) and that has no attachment; not the notices this run's lists
//   already returned. Earliest close first, at most LATE_ATTACHMENT_LOOKUP_CAP.
// - One request per 공고번호 to the 용역 list operation (inqryDiv=2): the list
//   item carries the attachment URLs (ntceSpecDocUrl1..10).
// - A row is written only when files were found. The write goes through
//   mergeBid, which sets a notice that gained files back to api_only with a
//   fresh attempt count, so the next extraction run reads them.
// - Stops on a quota, key or deadline error, or when the caller says so.

import type { AdminClient } from "../supabase/admin";
import { parseAttachments } from "../db/mappers";
import type { G2bClient } from "./client";
import { G2bDeadlineError, G2bKeyError, G2bQuotaError, redactSecret } from "./envelope";
import { EXISTING_BID_COLUMNS, mergeBid, type ExistingBid } from "./merge";
import { normalizeBid, noticeKey } from "./normalize";
import { BID_SERVICE, INQRY_DIV, LATE_ATTACHMENT_LOOKUP_CAP, OPS } from "./spec";

export type LateAttachmentMode = "per-notice" | "failed" | "skipped";

export interface LateAttachmentResult {
  mode: LateAttachmentMode;
  /** Notices asked about. */
  tried: number;
  /** Notices that now have attachments and were queued for extraction. */
  found: number;
  /** First error, redacted, if any. */
  warning?: string;
}

/** Rows read to find the candidates among them (open notices whose extraction ended without a result). */
const READ_LIMIT = 500;

const stops = (err: unknown) => err instanceof G2bQuotaError || err instanceof G2bKeyError || err instanceof G2bDeadlineError;

const text = (err: unknown, secret: string) => redactSecret(err instanceof Error ? err.message : String(err), secret).slice(0, 300);

async function readCandidates(db: AdminClient, now: Date): Promise<{ id: string; bid_no: string }[]> {
  const { data, error } = await db
    .from("bids_current")
    .select("id,bid_no,close_at,attachments")
    .eq("is_sw", true)
    .eq("cancelled", false)
    .in("requirements_status", ["failed", "unsupported"])
    .gte("close_at", now.toISOString())
    .order("close_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(READ_LIMIT);
  if (error) throw new Error(`첨부 없는 공고 조회 실패: ${error.message}`);
  return (data ?? []).filter((r) => parseAttachments(r.attachments).length === 0) as { id: string; bid_no: string }[];
}

export async function fillLateAttachments(opts: {
  db: AdminClient;
  client: G2bClient;
  now: Date;
  secret: string;
  /** Notice ids this run's lists returned: read already. */
  listed: ReadonlySet<string>;
  stopEarly: () => boolean;
  log: (line: string) => void;
  cap?: number;
}): Promise<LateAttachmentResult> {
  const { db, client, now, secret, listed, stopEarly, log } = opts;
  let todo: { id: string; bid_no: string }[];
  try {
    todo = (await readCandidates(db, now)).filter((c) => !listed.has(c.id)).slice(0, opts.cap ?? LATE_ATTACHMENT_LOOKUP_CAP);
  } catch (err) {
    const warning = text(err, secret);
    log(`[collect] ${warning}`);
    return { mode: "failed", tried: 0, found: 0, warning };
  }
  if (todo.length === 0) return { mode: "skipped", tried: 0, found: 0 };

  let stop = false;
  let tried = 0;
  let failures = 0;
  let found = 0;
  let warning: string | undefined;

  const lookUp = async (c: { id: string; bid_no: string }) => {
    tried++;
    try {
      const r = await client.list(BID_SERVICE, OPS.bidListServc, { inqryDiv: INQRY_DIV.byNumber, bidNtceNo: c.bid_no }, { maxPages: 1 });
      const item = r.items.find((it) => noticeKey(it) === c.id);
      // Nothing else is looked up here, so the stored 면허제한 and 지역 items are carried over (merge.ts).
      const incoming = item ? normalizeBid(item, { licenseCovered: false, regionCovered: false }, new Date()) : null;
      if (!incoming || parseAttachments(incoming.row.attachments).length === 0) return;

      const { data, error } = await db.from("bids").select(EXISTING_BID_COLUMNS).in("id", [c.id]);
      if (error) throw new Error(`bids 조회 실패: ${error.message}`);
      const existing = ((data ?? []) as unknown as ExistingBid[])[0];
      if (!existing) return;
      const { error: writeError } = await db.from("bids").upsert([mergeBid(existing, incoming).row], { onConflict: "id" });
      if (writeError) throw new Error(`bids 저장 실패: ${writeError.message}`);
      found++;
      log(`[collect] ${c.id}: attachments appeared after the notice, queued for extraction`);
    } catch (err) {
      failures++;
      if (stops(err)) stop = true;
      warning ??= `늦은 첨부 조회 실패: ${text(err, secret)}`;
    }
  };

  let next = 0;
  const worker = async () => {
    while (next < todo.length && !stop && !stopEarly()) await lookUp(todo[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));

  if (warning) log(`[collect] ${warning}`);
  if (tried === 0) return { mode: "skipped", tried, found, warning };
  return { mode: failures === tried ? "failed" : "per-notice", tried, found, warning };
}
