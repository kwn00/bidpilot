// The list rules for notices, kept pure so they are unit-tested and shared by
// both data sources.
//
// 나라장터 publishes a 변경공고 or 취소공고 as a new 차수 (bid_ord) of the same
// 공고번호, and the collector stores every 차수 as its own row. A list must show
// one card per 공고번호, the latest 차수, so an amended notice does not appear
// twice and a cancelled one does not live on through its earlier 차수.

import type { Bid, Requirement } from "../domain/types";
import { LIST_LIMIT, type BidList, type WatchedBid } from "./source";

/** 차수 order: numeric when both are numbers ("000" < "001" < "010"), else text. */
export function compareOrd(a: string, b: string): number {
  const x = Number(a);
  const y = Number(b);
  if (Number.isFinite(x) && Number.isFinite(y) && a.trim() !== "" && b.trim() !== "") return x - y;
  return a.localeCompare(b);
}

/** The latest 차수 of each 공고번호. */
export function latestByNo<T extends Pick<Bid, "no" | "ord">>(bids: readonly T[]): Map<string, T> {
  const latest = new Map<string, T>();
  for (const b of bids) {
    const cur = latest.get(b.no);
    if (!cur || compareOrd(b.ord, cur.ord) > 0) latest.set(b.no, b);
  }
  return latest;
}

/**
 * What the engine and the list cards read of a requirement. The engine reads
 * the 업종 quote (its 미충족 note) and the 실적 quote (how many records, whether
 * they add up, how narrow the field is: lib/domain/records.ts), so list and
 * detail reach the same verdict. A 확인필요 reason (manual, licenseCheck) only
 * becomes the note of a 확인필요 check, which list cards never show (they show
 * its title); the detail page reads the full notice.
 */
function slimRequirement(r: Requirement): Requirement {
  if (r.rule.type === "license") return r;
  const source = { kind: r.source.kind, label: "", quote: r.rule.type === "record" ? r.source.quote : "" };
  if (r.rule.type === "manual" || r.rule.type === "licenseCheck") return { ...r, rule: { ...r.rule, reason: "" }, source };
  return { ...r, source };
}

/**
 * A notice trimmed for feeds, the watchlist and the profile preview; still a
 * valid Bid for the eligibility engine and the list cards. Idempotent.
 * Optional fields are left out rather than set to undefined, which the RSC
 * payload would spell out for every one of up to LIST_LIMIT notices.
 */
export function listBid(bid: Bid): Bid {
  const out: Bid = {
    id: bid.id,
    source: bid.source,
    no: bid.no,
    ord: bid.ord,
    title: bid.title,
    agency: bid.agency,
    localGov: bid.localGov,
    workType: bid.workType,
    method: bid.method,
    estPrice: bid.estPrice,
    postedAt: bid.postedAt,
    closeAt: bid.closeAt,
    openAt: bid.openAt,
    attachments: [],
    keywords: bid.keywords,
    summary: "",
    scope: [],
    requirements: bid.requirements.map(slimRequirement),
    requirementsStatus: bid.requirementsStatus,
    competition: bid.competition.incumbent ? { incumbent: bid.competition.incumbent } : {},
  };
  if (bid.demandAgency) out.demandAgency = bid.demandAgency;
  if (bid.method === "other" && bid.contractMethodName) out.contractMethodName = bid.contractMethodName;
  if (bid.amended) out.amended = { reason: bid.amended.reason, at: bid.amended.at };
  if (bid.urgent) out.urgent = true;
  if (bid.cancelled) out.cancelled = true;
  if (bid.swReasons) out.swReasons = bid.swReasons;
  return out;
}

const closeTime = (b: Bid) => {
  const t = Date.parse(b.closeAt);
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};

/**
 * The DataSource.listBids() contract applied to candidate rows: the latest
 * 차수 per 공고번호, without cancelled notices, closing no earlier than `now`,
 * closing soonest first (then by id), at most `limit`, trimmed with listBid.
 * `truncated` when more rows qualified than the limit.
 *
 * The latest 차수 is chosen among every row given, so a caller can pass 차수
 * that already closed (e.g. those within CLOSED_GRACE_MS) to keep an earlier
 * 차수 from standing in for a newer one that closed; those rows are never listed.
 */
export function openBids(bids: readonly Bid[], now: Date, limit = LIST_LIMIT): BidList {
  const from = now.getTime();
  const open = [...latestByNo(bids).values()]
    .filter((b) => !b.cancelled && Date.parse(b.closeAt) >= from)
    .sort((a, b) => closeTime(a) - closeTime(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { bids: open.slice(0, limit).map(listBid), truncated: open.length > limit };
}

/** Ids as given, without duplicates or values that cannot be ids, at most `max`. */
export function uniqueIds(ids: readonly unknown[], isId: (v: unknown) => v is string, max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (out.length >= max) break;
    if (!isId(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** What getWatchedBids() needs to know about the newest 차수 of a 공고번호. */
export type LatestOrd = Pick<Bid, "id" | "no" | "ord" | "closeAt" | "cancelled">;

/**
 * Each watched id as it stands now, in the order given.
 * `saved`: the watched rows that exist; `latest`: the newest 차수 per 공고번호
 * among every 차수 of those 공고번호 (see latestByNo).
 */
export function resolveWatched(
  ids: readonly string[],
  saved: readonly Bid[],
  latest: ReadonlyMap<string, LatestOrd>,
  now: Date,
): WatchedBid[] {
  const byId = new Map(saved.map((b) => [b.id, b]));
  return ids.map((id): WatchedBid => {
    const found = byId.get(id);
    if (!found) return { id, state: "missing", bid: null };
    const bid = listBid(found);
    const last = latest.get(bid.no);
    if (last && last.id !== bid.id && compareOrd(last.ord, bid.ord) > 0) {
      if (last.cancelled) return { id, state: "cancelled", bid };
      return { id, state: "superseded", bid, current: { id: last.id, ord: last.ord, closeAt: last.closeAt } };
    }
    if (bid.cancelled) return { id, state: "cancelled", bid };
    return { id, state: Date.parse(bid.closeAt) < now.getTime() ? "closed" : "open", bid };
  });
}
