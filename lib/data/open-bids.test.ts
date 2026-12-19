import { describe, expect, it } from "vitest";
import type { Bid, Profile, Requirement } from "../domain/types";
import { matchBid } from "../domain/match";
import { getDemoData } from "../demo";
import { latestByNo, listBid, openBids, resolveWatched, uniqueIds } from "./open-bids";
import { LIST_LIMIT } from "./source";

const NOW = new Date("2026-11-30T03:00:00Z");

function bid(no: string, ord: string, over: Partial<Bid> = {}): Bid {
  return {
    id: `${no}-${ord}`,
    source: "live",
    no,
    ord,
    title: `${no} ${ord}`,
    agency: "기관",
    localGov: false,
    workType: "일반용역",
    method: "other",
    estPrice: null,
    postedAt: "2026-11-28T00:00:00Z",
    closeAt: "2026-12-05T01:00:00Z",
    openAt: "2026-12-05T02:00:00Z",
    attachments: [],
    keywords: [],
    summary: "",
    scope: [],
    requirements: [],
    requirementsStatus: "api_only",
    competition: {},
    ...over,
  };
}

const ids = (list: { bids: Bid[] }) => list.bids.map((b) => b.id);

describe("openBids", () => {
  it("keeps only the latest 차수 of each 공고번호", () => {
    const list = openBids([bid("A", "000"), bid("A", "002"), bid("A", "001"), bid("B", "000")], NOW);
    expect(ids(list).sort()).toEqual(["A-002", "B-000"]);
  });

  it("hides a notice whose latest 차수 is a cancellation", () => {
    const list = openBids([bid("A", "000"), bid("A", "001", { cancelled: true })], NOW);
    expect(list).toEqual({ bids: [], truncated: false });
  });

  it("lists no notice that already closed, so none takes a slot", () => {
    const list = openBids(
      [
        bid("A", "000", { closeAt: "2026-11-30T02:59:00Z" }), // a minute ago
        bid("B", "000", { closeAt: "2026-11-29T04:00:00Z" }), // 23h ago
        bid("C", "000", { closeAt: "2026-11-30T03:00:00Z" }), // now
        bid("D", "000", { closeAt: "2026-12-01T03:00:00Z" }),
      ],
      NOW,
      2,
    );
    expect(list).toMatchObject({ truncated: false });
    expect(list.bids.map((b) => b.no)).toEqual(["C", "D"]);
  });

  it("lets a newer 차수 that already closed hide an earlier open one", () => {
    // 변경공고 moved the deadline earlier, and it has passed.
    const list = openBids([bid("A", "000"), bid("A", "001", { closeAt: "2026-11-30T01:00:00Z" })], NOW);
    expect(list.bids).toEqual([]);
  });

  it("sorts by deadline, soonest first, then by id", () => {
    const list = openBids(
      [
        bid("A", "000", { closeAt: "2026-12-09T00:00:00Z", postedAt: "2026-11-29T00:00:00Z" }),
        bid("C", "000", { closeAt: "2026-12-01T00:00:00Z", postedAt: "2026-11-20T00:00:00Z" }),
        bid("B", "000", { closeAt: "2026-12-01T00:00:00Z", postedAt: "2026-11-21T00:00:00Z" }),
      ],
      NOW,
    );
    expect(list.bids.map((b) => b.no)).toEqual(["B", "C", "A"]);
  });

  it("caps the list and keeps the notices closing soonest, reporting the cut", () => {
    // A notice posted long ago that closes tomorrow must survive the cap.
    const old = bid("OLD", "000", { postedAt: "2026-11-01T00:00:00Z", closeAt: "2026-12-01T00:00:00Z" });
    const many = Array.from({ length: LIST_LIMIT + 50 }, (_, i) =>
      bid(`N${String(i).padStart(4, "0")}`, "000", { postedAt: "2026-11-29T00:00:00Z", closeAt: "2026-12-10T00:00:00Z" }),
    );
    const list = openBids([...many, old], NOW);
    expect(list.bids).toHaveLength(LIST_LIMIT);
    expect(list.truncated).toBe(true);
    expect(list.bids[0]!.id).toBe("OLD-000");
    expect(openBids(many.slice(0, LIST_LIMIT), NOW).truncated).toBe(false);
  });

  it("returns rows trimmed for lists", () => {
    const full = bid("A", "000", { summary: "요약", scope: ["범위"], attachments: [{ name: "a", url: "https://x" }] });
    expect(openBids([full], NOW).bids[0]).toMatchObject({ summary: "", scope: [], attachments: [] });
  });
});

describe("listBid", () => {
  const demo = getDemoData(NOW).bids.find((b) => b.id === "b01")!;

  it("keeps what cards and the engine read, and drops the rest", () => {
    const slim = listBid(demo);
    expect(slim).toMatchObject({ id: "b01", title: demo.title, closeAt: demo.closeAt, keywords: demo.keywords });
    // A 확인필요 reason is the note of a 확인필요 check, which list cards never show.
    const noReason = (r: Requirement["rule"]) => (r.type === "manual" || r.type === "licenseCheck" ? { ...r, reason: "" } : r);
    expect(slim.requirements.map((r) => r.rule)).toEqual(demo.requirements.map((r) => noReason(r.rule)));
    expect(slim.competition).toEqual({ incumbent: demo.competition.incumbent });
    expect(slim.summary).toBe("");
    expect(slim.ratio).toBeUndefined();
    // The engine reads the 업종 quote (its 미충족 note) and the 실적 quote; no other quote.
    const quoted = (r: Requirement) => r.rule.type === "license" || r.rule.type === "record";
    expect(slim.requirements.filter(quoted).every((r) => r.source.quote !== "")).toBe(true);
    expect(slim.requirements.filter((r) => !quoted(r)).every((r) => r.source.quote === "")).toBe(true);
    expect(listBid(slim)).toEqual(slim);
  });

  it("judges a 실적 condition from its quote, as the detail page does", () => {
    const data = getDemoData(NOW);
    const year = Number(NOW.toISOString().slice(0, 4));
    const profile: Profile = {
      ...data.profile,
      records: [{ id: "r1", title: "민원 시스템 구축", agency: "가상기관", amount: 500_000_000, year: year - 1, keywords: ["민원"] }],
    };
    const full: Bid = {
      ...bid("A", "000"),
      requirements: [
        {
          id: "record",
          title: "수행 실적",
          rule: { type: "record", keywords: ["민원"], minAmount: 100_000_000, withinYears: 5 },
          source: { kind: "attachment", label: "입찰공고문", quote: "최근 5년 이내 민원 시스템 구축 실적 1건 이상" },
        },
      ],
    };
    const status = (b: Bid) => matchBid(b, profile, NOW).checks.find((c) => c.requirement.id === "record")!.status;
    // The quote names the field the record is in, so the record counts (without
    // the quote the list said 확인필요 while the detail page said 충족).
    expect(status(full)).toBe("pass");
    expect(status(listBid(full))).toBe(status(full));
  });

  it("leaves unset optional fields out instead of writing undefined", () => {
    const slim = listBid(bid("A", "000"));
    for (const k of ["demandAgency", "contractMethodName", "amended", "urgent", "cancelled", "swReasons"]) expect(k in slim).toBe(false);
  });

  it("keeps the SW reasons, which the feed's 공고명-only filter reads", () => {
    expect(listBid({ ...bid("A", "000"), swReasons: ["공고명 '정보시스템'"] }).swReasons).toEqual(["공고명 '정보시스템'"]);
  });

  it("keeps a trimmed demo notice near 1.3 KB of JSON (LIST_LIMIT is sized from this)", () => {
    const sizes = getDemoData(NOW).bids.map((b) => Buffer.byteLength(JSON.stringify(listBid(b)), "utf8"));
    const avg = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    expect(avg).toBeLessThan(1_500);
    expect(Math.max(...sizes)).toBeLessThan(2_000);
    expect(avg * LIST_LIMIT).toBeLessThan(3_750_000);
  });
});

describe("resolveWatched", () => {
  const latest = (rows: Bid[]) => latestByNo(rows);

  it("tells open, closed, cancelled, superseded and missing notices apart, in the given order", () => {
    const open = bid("A", "000");
    const closed = bid("B", "000", { closeAt: "2026-11-29T00:00:00Z" });
    const cancelledSelf = bid("C", "000", { cancelled: true });
    const replaced = bid("D", "000");
    const newer = bid("D", "001", { closeAt: "2026-12-12T01:00:00Z" });
    const withdrawn = bid("E", "000");
    const withdrawal = bid("E", "001", { cancelled: true, closeAt: "2026-11-01T00:00:00Z" });
    const saved = [open, closed, cancelledSelf, replaced, withdrawn];
    const all = [...saved, newer, withdrawal];
    const out = resolveWatched(["E-000", "A-000", "B-000", "C-000", "D-000", "Z-000"], saved, latest(all), NOW);
    expect(out.map((w) => [w.id, w.state])).toEqual([
      ["E-000", "cancelled"],
      ["A-000", "open"],
      ["B-000", "closed"],
      ["C-000", "cancelled"],
      ["D-000", "superseded"],
      ["Z-000", "missing"],
    ]);
    expect(out.find((w) => w.id === "D-000")!.current).toEqual({ id: "D-001", ord: "001", closeAt: newer.closeAt });
    expect(out.find((w) => w.id === "Z-000")!.bid).toBeNull();
    expect(out.find((w) => w.id === "A-000")!.bid!.summary).toBe("");
  });

  it("treats the newest 차수 itself as current, even when it closed", () => {
    const only = bid("A", "001", { closeAt: "2026-11-20T00:00:00Z" });
    expect(resolveWatched(["A-001"], [only], latest([bid("A", "000"), only]), NOW)[0]!.state).toBe("closed");
  });
});

describe("uniqueIds", () => {
  it("drops duplicates and non-ids and stops at the maximum", () => {
    const isId = (v: unknown): v is string => typeof v === "string" && v !== "";
    expect(uniqueIds(["a", "a", "", 3, "b", "c"], isId, 2)).toEqual(["a", "b"]);
  });
});
