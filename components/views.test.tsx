import { describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import type { Bid, MatchResult } from "@/lib/domain/types";
import { matchBid } from "@/lib/domain/match";
import { demoProfile, getDemoData } from "@/lib/demo";
import { AppInfoProvider, ToastProvider, type AppInfo } from "./app-context";
import { WorkspaceProvider, normalizeProfile, normalizeWatchlist } from "./workspace";
import { BidDetail } from "./BidDetail";
import { TodayView } from "./TodayView";
import { WatchlistView } from "./WatchlistView";
import { PrespecItem } from "./PrespecItem";
import { DDay } from "./primitives";
import type { WatchedBid } from "@/lib/data/source";
import { memoMarkdown, memoOpinion, templateDraft } from "./drafts";
import { listBid } from "./slim";

// Server-render the views with the shapes live notices have (no 추정가격,
// 계약방법 'other', no competition data, attachments not read yet) and make
// sure nothing prints NaN/undefined and the fallbacks show.

const NOW = new Date("2026-12-01T01:00:00Z");
const profile = demoProfile(NOW);
const DAY = 86_400_000;
const iso = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();

function liveBid(over: Partial<Bid> = {}): Bid {
  return {
    id: "R26BK01234567-000",
    source: "live",
    no: "R26BK01234567",
    ord: "000",
    title: "가상시 정보시스템 유지관리 용역",
    agency: "가상시",
    localGov: true,
    workType: "일반용역",
    method: "other",
    contractMethodName: "제한경쟁(최저가)",
    estPrice: null,
    postedAt: iso(0),
    closeAt: iso(5),
    openAt: iso(5.05),
    noticeUrl: "https://www.g2b.go.kr/notice/R26BK01234567",
    attachments: [
      { name: "입찰공고문.hwpx", url: "https://www.g2b.go.kr/file/1" },
      { name: "bad", url: "javascript:alert(1)" },
    ],
    keywords: ["유지관리"],
    summary: "",
    scope: [],
    requirements: [
      {
        id: "license",
        title: "업종(면허) 제한",
        rule: { type: "license", anyOf: ["1468"] },
        source: { kind: "api", label: "면허제한정보", quote: "소프트웨어사업자 [1468]" },
      },
    ],
    requirementsStatus: "pending",
    competition: {},
    ...over,
  };
}

function wrap(node: ReactNode, mode: AppInfo["mode"] = "live", user: { signedIn?: boolean; watchlist?: string[] } = {}) {
  const signedIn = user.signedIn ?? false;
  return (
    <AppInfoProvider value={{ mode, collectedAt: iso(-0.1), authAvailable: true, aiConfigured: false, email: signedIn ? "a@example.com" : null }}>
      <ToastProvider>
        <WorkspaceProvider init={{ profile, customized: false, watchlist: user.watchlist ?? [] }} demoProfile={profile} signedIn={signedIn} mode={mode}>
          {node}
        </WorkspaceProvider>
      </ToastProvider>
    </AppInfoProvider>
  );
}

const noJunk = (html: string) => {
  expect(html).not.toMatch(/NaN|undefined|Infinity/);
};

describe("BidDetail with live-shaped notices", () => {
  it("renders fallbacks for unknown price, method 'other', no competition and unread attachments", () => {
    const html = renderToString(wrap(<BidDetail bid={liveBid()} now={NOW.toISOString()} />));
    noJunk(html);
    expect(html).toContain("제한경쟁(최저가)");
    expect(html).toContain("미공개");
    expect(html).toContain("경쟁 데이터 수집 전");
    expect(html).toContain("첨부 문서 분석 대기 중");
    expect(html).toContain("공고 원문 열기");
    expect(html).toContain('href="https://www.g2b.go.kr/notice/R26BK01234567"');
    expect(html).toContain("입찰공고문.hwpx");
    expect(html).not.toContain("javascript:");
    // No price tool for a method it does not model.
    expect(html).not.toContain("가격점수 시뮬레이터");
    expect(html).not.toContain("투찰 구간 계산기");
    // Unread attachments: never 참여가능.
    expect(html).toContain("확인필요");
  });

  it("hides the qualification calculator when neither 기초금액 nor 추정가격 is known", () => {
    const html = renderToString(wrap(<BidDetail bid={liveBid({ method: "qualification" })} now={NOW.toISOString()} />));
    noJunk(html);
    expect(html).not.toContain("투찰 구간 계산기");
  });

  it("assumes 기초금액 from 추정가격 and says so", () => {
    const html = renderToString(wrap(<BidDetail bid={liveBid({ method: "qualification", estPrice: 90_000_000 })} now={NOW.toISOString()} />));
    noJunk(html);
    expect(html).toContain("투찰 구간 계산기");
    expect(html).toContain("추정가격 × 1.1");
  });

  it("runs the negotiation simulator without 배점 or 추정가격", () => {
    const html = renderToString(wrap(<BidDetail bid={liveBid({ method: "negotiation" })} now={NOW.toISOString()} />));
    noJunk(html);
    expect(html).toContain("가격점수 시뮬레이터");
    expect(html).toContain("기술 90 : 가격 10 가정");
    expect(html).toContain("투찰금액은 계산하지 않았어요");
  });

  it("keeps the demo copy in demo mode", () => {
    const bid = getDemoData(NOW).bids.find((b) => b.id === "b01")!;
    const html = renderToString(wrap(<BidDetail bid={bid} now={NOW.toISOString()} />, "demo"));
    noJunk(html);
    expect(html).toContain("가상 데이터");
    expect(html).toContain("가상 공고라 나라장터에는 원문이 없습니다");
  });
});

describe("TodayView with many notices", () => {
  it("shows the first 30 cards per group with a 더 보기 button", () => {
    const bids = Array.from({ length: 75 }, (_, i) =>
      listBid(liveBid({ id: `R26BK0${1000 + i}-000`, no: `R26BK0${1000 + i}`, title: `가상 공고 ${i}` })),
    );
    const html = renderToString(wrap(<TodayView bids={bids} prespecs={[]} now={NOW.toISOString()} />));
    noJunk(html);
    expect(html.match(/class="bid-card /g)?.length).toBe(30);
    expect(html).toContain("건 더 보기");
    expect(html).toContain("남은 <!-- -->45<!-- -->건");
    expect(html).toContain("실데이터");
    expect(html).toContain('id="feed-q"');
    expect(html).toContain("기타 계약방법");
  });

  it("says plainly when the list was cut at the limit", () => {
    const html = renderToString(wrap(<TodayView bids={[listBid(liveBid())]} prespecs={[]} now={NOW.toISOString()} truncatedAt={1000} />));
    expect(html).toContain("마감이 가까운 <!-- -->1,000<!-- -->건만 불러왔어요");
    expect(renderToString(wrap(<TodayView bids={[listBid(liveBid())]} prespecs={[]} now={NOW.toISOString()} />))).not.toContain("건만 불러왔어요");
  });

  it("leaves closed notices out of the feed", () => {
    const html = renderToString(
      wrap(<TodayView bids={[liveBid({ closeAt: iso(-0.5) })]} prespecs={[]} now={NOW.toISOString()} />),
    );
    expect(html).toContain("진행 중인 공고가 없어요");
  });
});

describe("WatchlistView", () => {
  const now = NOW.toISOString();

  it("does not claim an empty list for a visitor before their browser's list is read", () => {
    const html = renderToString(wrap(<WatchlistView initial={[]} listFailed={false} now={now} />));
    expect(html).toContain("관심 공고를 불러오는 중이에요");
    expect(html).not.toContain("아직 담아 둔 공고가 없어요");
    expect(html).toContain("로그인하면 프로필과 관심 공고가 저장돼요");
  });

  it("shows the empty state for a signed-in viewer with nothing saved", () => {
    const html = renderToString(wrap(<WatchlistView initial={[]} listFailed={false} now={now} />, "live", { signedIn: true }));
    expect(html).toContain("아직 담아 둔 공고가 없어요");
    expect(html).toContain("담아 둔 공고 0건");
  });

  it("says the list could not be read instead of claiming nothing is saved", () => {
    const html = renderToString(wrap(<WatchlistView initial={[]} listFailed now={now} />, "live", { signedIn: true }));
    expect(html).toContain("관심 공고 목록을 불러오지 못했어요");
    expect(html).not.toContain("아직 담아 둔 공고가 없어요");
  });

  it("keeps closed, cancelled and superseded notices with their state", () => {
    const open = listBid(liveBid());
    const closed = listBid(liveBid({ id: "R26BK00000002-000", no: "R26BK00000002", title: "마감된 공고", closeAt: iso(-3) }));
    const cancelled = listBid(liveBid({ id: "R26BK00000003-000", no: "R26BK00000003", title: "취소된 공고" }));
    const replaced = listBid(liveBid({ id: "R26BK00000004-000", no: "R26BK00000004", title: "바뀐 공고" }));
    const initial: WatchedBid[] = [
      { id: closed.id, state: "closed", bid: closed },
      { id: open.id, state: "open", bid: open },
      { id: cancelled.id, state: "cancelled", bid: cancelled },
      { id: replaced.id, state: "superseded", bid: replaced, current: { id: "R26BK00000004-001", ord: "001", closeAt: iso(7) } },
      { id: "R26BK00000005-000", state: "missing", bid: null },
    ];
    const ids = initial.map((w) => w.id);
    const html = renderToString(wrap(<WatchlistView initial={initial} listFailed={false} now={now} />, "live", { signedIn: true, watchlist: ids }));
    noJunk(html);
    expect(html).toContain("담아 둔 공고 5건");
    expect(html.match(/class="bid-card /g)?.length).toBe(5);
    expect(html).toContain("진행 중인 공고 <!-- -->1<!-- -->건");
    for (const text of ["마감", "취소", "새 차수로 대체됨", "찾을 수 없음", "마감된 공고", "취소된 공고"]) expect(html).toContain(text);
    expect(html).toContain('href="/bids/R26BK00000004-001"');
    expect(html.match(/aria-label="관심 공고: /g)?.length).toBe(5);
  });
});

describe("dates from the server render", () => {
  it("decides D-day and 마감 from the given clock, not the machine's", () => {
    const close = "2026-12-01T01:00:00Z";
    expect(renderToString(<DDay date={close} now="2026-12-01T00:59:00Z" />)).toContain("D-day");
    expect(renderToString(<DDay date={close} now="2026-12-01T01:01:00Z" />)).toContain("마감");
    expect(renderToString(<DDay date={close} now="2026-11-28T01:00:00Z" />)).toContain("D-3");
  });

  it("marks a pre-spec's comment deadline from the given clock", () => {
    const p = getDemoData(NOW).prespecs.find((x) => x.linkedBidIds.length === 0)!;
    expect(renderToString(<PrespecItem p={p} now={new Date(Date.parse(p.opinionCloseAt) + 60_000).toISOString()} />)).toContain("의견 마감됨");
    expect(renderToString(<PrespecItem p={p} now={new Date(Date.parse(p.opinionCloseAt) - 60_000).toISOString()} />)).toContain("의견 마감 ");
  });
});

describe("drafts on live-shaped notices", () => {
  const methods: Bid["method"][] = ["negotiation", "qualification", "other"];
  it.each(methods)("template, opinion and memo for %s have no NaN/undefined", (method) => {
    const m: MatchResult = matchBid(liveBid({ method }), profile, NOW);
    for (const text of [templateDraft(m, profile), memoOpinion(m, profile), memoMarkdown(m, profile, "의견", "입찰-2026-4567", NOW)]) {
      noJunk(text);
    }
    expect(memoMarkdown(m, profile, "의견", "입찰-2026-4567", NOW)).toContain("| 추정가격 | 미공개 |");
  });
});

describe("normalizing stored workspace data", () => {
  it("repairs a hand-edited profile instead of crashing", () => {
    const p = normalizeProfile(
      {
        companyName: "우리 회사",
        size: "giant",
        region: "서울특별시",
        licenses: [{ code: "1468" }, { code: "1468", name: "dup" }, null, 3],
        records: [{ id: "a", title: "x", amount: "1000", year: "2025", keywords: "oops" }, { id: "a" }],
        interests: ["유지관리", 4, ""],
        amountMin: "abc",
      },
      profile,
    );
    expect(p).not.toBeNull();
    expect(p!.size).toBe(profile.size);
    expect(p!.region).toBe("서울");
    expect(p!.licenses).toEqual([{ code: "1468", name: "1468" }]);
    expect(p!.records.map((r) => r.id)).toEqual(["a", "a-1"]);
    expect(p!.records[0]).toMatchObject({ amount: 1000, year: 2025, keywords: [] });
    expect(p!.interests).toEqual(["유지관리"]);
    expect(p!.amountMin).toBe(0);
    expect(normalizeProfile("nope", profile)).toBeNull();
    expect(normalizeWatchlist(["b01", 2, "b01"])).toEqual(["b01"]);
    expect(normalizeWatchlist({})).toBeNull();
  });
});
