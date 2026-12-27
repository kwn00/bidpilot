import { afterEach, describe, expect, it, vi } from "vitest";
import { packBids } from "@/lib/data/wire";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import type { Bid, MatchResult } from "@/lib/domain/types";
import { matchBid } from "@/lib/domain/match";
import { demoProfile, getDemoData } from "@/lib/demo";
import { AppInfoProvider, ToastProvider, type AppInfo } from "./app-context";
import { WorkspaceProvider, normalizeProfile } from "./workspace";
import { normalizeWatchlist } from "./watch-store";
import { BidDetail } from "./BidDetail";
import { TodayView } from "./TodayView";
import { CompanyForm, formStart } from "./CompanyForm";
import { LoadFailed } from "./LoadFailed";
import { WatchlistView } from "./WatchlistView";
import { PrespecItem } from "./PrespecItem";
import { PrespecsView } from "./PrespecsView";
import { DDay } from "./primitives";
import type { WatchedBid } from "@/lib/data/source";
import { memoBidLine, memoMarkdown, memoOpinion, memoSchedule, templateDraft } from "./drafts";
import { listBid } from "./slim";
import { BidCard } from "./BidCard";
import { needsCheckLabel, titleStem } from "./labels";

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
        <WorkspaceProvider init={{ profile, customized: false, watchlist: user.watchlist ?? [] }} demoProfile={profile} signedIn={signedIn} mode={mode} liveAvailable>
          {node}
        </WorkspaceProvider>
      </ToastProvider>
    </AppInfoProvider>
  );
}

/** Server HTML without the markers React puts between adjacent text nodes. */
const text = (html: string) => html.replace(/<!-- -->/g, "");

const noJunk = (html: string) => {
  expect(html).not.toMatch(/NaN|undefined|Infinity/);
};

describe("BidDetail with live-shaped notices", () => {
  it("renders fallbacks for unknown price, method 'other', no competition and unread attachments", () => {
    const html = renderToString(wrap(<BidDetail bid={liveBid()} now={NOW.toISOString()} />));
    noJunk(html);
    expect(html).toContain("제한경쟁(최저가)");
    expect(html).toContain("미공개");
    // No 개찰 결과 are collected: say so instead of promising them.
    expect(html).toContain("경쟁 데이터 없음");
    expect(html).toContain("개찰 결과는 아직 수집하지 않아");
    expect(html).not.toContain("쌓이면");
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

  it("says a notice has no attachments instead of blaming the file format", () => {
    for (const requirementsStatus of ["failed", "unsupported"] as const) {
      const none = renderToString(wrap(<BidDetail bid={liveBid({ requirementsStatus, attachments: [] })} now={NOW.toISOString()} />));
      expect(none).toContain("나라장터 공고 데이터에 첨부 문서가 없어요");
      expect(none).toContain("확인필요");
    }
    const unreadable = renderToString(wrap(<BidDetail bid={liveBid({ requirementsStatus: "unsupported" })} now={NOW.toISOString()} />));
    expect(unreadable).toContain("자동으로 읽을 수 없는 형식의 첨부 문서예요");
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
    // Not stored yet: unpublished, or not fetched yet. The note covers both.
    expect(html).toContain("기초금액을 아직 받아 오지 못해");
    expect(text(html)).toContain("기초금액(가정)");
    expect(text(html)).toContain("낙찰하한율(가정)");
    expect(html).toContain("공고 데이터에 낙찰하한율이 없어");
    // A published 낙찰하한율 is not labelled as assumed.
    const rated = text(renderToString(wrap(<BidDetail bid={liveBid({ method: "qualification", estPrice: 90_000_000, lowerRate: 87.745 })} now={NOW.toISOString()} />)));
    expect(rated).not.toContain("낙찰하한율(가정)");
    expect(rated).toContain("기초금액(가정)");
  });

  it("runs the negotiation simulator without 배점 or 추정가격", () => {
    const html = renderToString(wrap(<BidDetail bid={liveBid({ method: "negotiation" })} now={NOW.toISOString()} />));
    noJunk(html);
    expect(html).toContain("가격점수 시뮬레이터");
    expect(html).toContain("배점 정보 없음 · 기술 90 : 가격 10 가정");
    expect(html).toContain("공고 데이터에 기술·가격 배점이 없어 기술 90 : 가격 10으로 가정했습니다.");
    expect(text(html)).toContain("가격 배점(가정) 10점");
    expect(html).toContain("투찰금액은 계산하지 않았어요");
  });

  it("labels the notice's own 배점 as such, with no 가정", () => {
    const html = renderToString(wrap(<BidDetail bid={liveBid({ method: "negotiation", ratio: { tech: 80, price: 20 } })} now={NOW.toISOString()} />));
    noJunk(html);
    expect(html).toContain("공고 배점 · 기술 80 : 가격 20");
    expect(text(html)).toContain("공고의 가격 배점 20점");
    expect(html).not.toContain("가정");
    // 85% of the 80-point 기술 배점.
    expect(text(html)).toContain("배점의 85%(68.0점)");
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
    const html = renderToString(wrap(<TodayView bids={packBids(bids)} prespecs={[]} now={NOW.toISOString()} />));
    noJunk(html);
    expect(html.match(/class="bid-card /g)?.length).toBe(30);
    expect(html).toContain("건 더 보기");
    expect(html).toContain("남은 <!-- -->45<!-- -->건");
    expect(html).toContain("실데이터");
    expect(html).toContain('id="feed-q"');
    expect(html).toContain("기타 계약방법");
  });

  it("says plainly when the list was cut at the limit", () => {
    const html = renderToString(wrap(<TodayView bids={packBids([listBid(liveBid())])} prespecs={[]} now={NOW.toISOString()} truncatedAt={1000} />));
    expect(html).toContain("마감이 가까운 <!-- -->1,000<!-- -->건만 불러왔어요");
    expect(renderToString(wrap(<TodayView bids={packBids([listBid(liveBid())])} prespecs={[]} now={NOW.toISOString()} />))).not.toContain("건만 불러왔어요");
  });

  it("counts notices new since the last business day began, not counting excluded ones", () => {
    // NOW is Tuesday 2026-12-01 10:00 KST: the window starts Monday 11-30 00:00 KST.
    const at = (id: string, postedAt: string, title = `가상 공고 ${id}`) =>
      listBid(liveBid({ id: `R26BK0${id}-000`, no: `R26BK0${id}`, title, postedAt }));
    const bids = [
      at("1001", "2026-12-01T00:30:00Z"), // Tuesday 09:30 KST
      at("1002", "2026-11-29T15:00:00Z"), // Monday 00:00 KST
      at("1003", "2026-11-29T14:59:00Z"), // Sunday 23:59 KST: before the window
      at("1004", "2026-11-30T05:00:00Z", "가상시 하드웨어 유지관리"), // hidden by the demo's 제외 키워드
    ];
    const html = text(renderToString(wrap(<TodayView bids={packBids(bids)} prespecs={[]} now={NOW.toISOString()} />)));
    expect(html).toContain("진행 중인 SW 공고 3건을");
    expect(html).toContain("지난 영업일 이후 새로 올라온 공고는 2건입니다.");
    expect(html).not.toContain("오늘 새로 올라온");
  });

  it("uses one five-business-day deadline window in the brief and the rail", () => {
    // Tuesday 12-01: the window is Tue 12-01 … Mon 12-07.
    const ready = (id: string, closeAt: string) =>
      listBid(liveBid({ id: `R26BK0${id}-000`, no: `R26BK0${id}`, title: `가상 공고 ${id}`, closeAt, requirementsStatus: "extracted" }));
    const bids = [
      ready("2001", "2026-12-07T09:00:00Z"), // Monday 18:00 KST: the 5th business day
      ready("2002", "2026-12-08T01:00:00Z"), // Tuesday 12-08: within 7 days, past 5 business days
    ];
    const html = text(renderToString(wrap(<TodayView bids={packBids(bids)} prespecs={[]} now={NOW.toISOString()} />)));
    expect(html).toContain("참여가능 공고 <span class=\"brief__num\">2</span>건");
    expect(html).toContain("참여가능 공고 중 1건은 5영업일 안에 마감됩니다.");
    expect(html).not.toContain("7일 안에");
    expect(html).toContain("5영업일 안 마감");
    expect(html).not.toContain("이번 주");
    expect(html.match(/class="week__item"/g)?.length).toBe(1);
    const none = text(renderToString(wrap(<TodayView bids={packBids([bids[1]])} prespecs={[]} now={NOW.toISOString()} />)));
    expect(none).not.toContain("영업일 안에 마감됩니다");
    expect(none).toContain("5영업일 안에 마감하는 참여가능·확인필요 공고가 없어요.");
  });

  it("judges a visitor as the demo company, which has confirmed the 공통 조항, and says so", () => {
    const general = (clause: "registration" | "disqualification" | "conglomerate") => ({
      id: `g-${clause}`,
      title: clause,
      rule: { type: "general" as const, clause },
      source: { kind: "attachment" as const, label: "입찰공고문", quote: "" },
    });
    const bid = listBid(
      liveBid({
        requirementsStatus: "extracted",
        requirements: [...liveBid().requirements, general("registration"), general("disqualification"), general("conglomerate")],
      }),
    );
    const html = text(renderToString(wrap(<TodayView bids={packBids([bid])} prespecs={[]} now={NOW.toISOString()} />)));
    expect(html).toContain("참여가능 공고 <span class=\"brief__num\">1</span>건");
    expect(html).toMatch(/<p class="brief__demo">데모 회사 기준입니다\. <a class="link" href="\/company">내 회사로 바꾸기<\/a><\/p>/);
    // A saved profile is the viewer's own company: no note.
    const own = renderToString(
      <AppInfoProvider value={{ mode: "live", collectedAt: null, authAvailable: true, aiConfigured: false, email: "a@example.com" }}>
        <ToastProvider>
          <WorkspaceProvider init={{ profile, customized: true, watchlist: [] }} demoProfile={profile} signedIn mode="live" liveAvailable>
            <TodayView bids={packBids([bid])} prespecs={[]} now={NOW.toISOString()} />
          </WorkspaceProvider>
        </ToastProvider>
      </AppInfoProvider>,
    );
    expect(own).not.toContain("데모 회사 기준입니다");
  });

  it("leaves closed notices out of the feed", () => {
    const html = renderToString(
      wrap(<TodayView bids={packBids([liveBid({ closeAt: iso(-0.5) })])} prespecs={[]} now={NOW.toISOString()} />),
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
    expect(html).toContain("로그인하면 프로필과 관심 공고를 계정에 저장할 수 있어요");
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

  it("labels each card by origin while the pages show demo notices, since live ones can be listed too", () => {
    const live = listBid(liveBid());
    const demo = listBid(getDemoData(NOW).bids.find((b) => b.id === "b01")!);
    const initial: WatchedBid[] = [
      { id: live.id, state: "open", bid: live },
      { id: demo.id, state: "open", bid: demo },
    ];
    const watchlist = initial.map((w) => w.id);
    const html = renderToString(wrap(<WatchlistView initial={initial} listFailed={false} now={now} />, "demo", { signedIn: true, watchlist }));
    expect(html.match(/class="demo-badge"/g)?.length).toBe(1);
    expect(html.match(/class="live-badge"/g)?.length).toBe(1);
    // In live mode every card is live: no per-card label.
    const liveOnly = renderToString(wrap(<WatchlistView initial={initial.slice(0, 1)} listFailed={false} now={now} />, "live", { signedIn: true, watchlist: [live.id] }));
    expect(liveOnly).not.toMatch(/demo-badge|live-badge/);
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

describe("verdicts from the server render", () => {
  // The server's clock is well past a certificate's expiry; this machine's
  // clock is set before it. Verdicts must follow the server, as hydration will.
  const SERVER_NOW = new Date("2027-06-01T01:00:00Z");
  const dpBid = (closeAt: string) =>
    listBid(
      liveBid({
        closeAt,
        requirementsStatus: "extracted",
        requirements: [
          {
            id: "dp",
            title: "직접생산확인",
            rule: { type: "directProduction", product: "정보시스템유지관리서비스" },
            source: { kind: "attachment", label: "입찰공고문 제3조", quote: "" },
          },
        ],
      }),
    );
  const certProfile = { ...profile, directProduction: [{ product: "정보시스템유지관리서비스", validUntil: "2027-03-01" }] };
  const withProfile = (node: ReactNode) => (
    <AppInfoProvider value={{ mode: "live", collectedAt: null, authAvailable: true, aiConfigured: false, email: null }}>
      <ToastProvider>
        <WorkspaceProvider init={{ profile: certProfile, customized: true, watchlist: [] }} demoProfile={profile} signedIn mode="live" liveAvailable>
          {node}
        </WorkspaceProvider>
      </ToastProvider>
    </AppInfoProvider>
  );

  afterEach(() => {
    vi.useRealTimers();
  });

  it("judges the feed with the server's clock, not the machine's", () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T01:00:00Z") });
    const bid = dpBid(new Date(SERVER_NOW.getTime() + 5 * DAY).toISOString());
    const html = renderToString(withProfile(<TodayView bids={packBids([bid])} prespecs={[]} now={SERVER_NOW.toISOString()} />));
    // Expired at the server's date: 참여불가, not the 확인필요 the machine's date would give.
    expect(html).toContain("참여불가 <!-- -->1<!-- -->건");
    expect(html).not.toContain("group__heading--check");
  });

  it("judges the profile preview with the server's clock, and says when the notices could not be read", () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T01:00:00Z") });
    const bid = dpBid(new Date(SERVER_NOW.getTime() + 5 * DAY).toISOString());
    const form = (failed: boolean) =>
      renderToString(
        withProfile(
          <CompanyForm bids={packBids(failed ? [] : [bid])} bidsFailed={failed} now={SERVER_NOW.toISOString()} knownLicenses={[]} knownDpProducts={[]} />,
        ),
      );
    const html = form(false);
    expect(html).toMatch(/참여불가<\/dt><dd><span class="num">1<\/span>/);
    expect(html).toMatch(/확인필요<\/dt><dd><span class="num">0<\/span>/);
    // The draft is the saved profile, so 저장 전 and 저장 후 are judged alike: no change badge.
    expect(html).not.toContain('class="delta');
    const failed = form(true);
    expect(failed).toContain("미리보기를 계산하지 못했어요");
    expect(failed).not.toContain("공고 <!-- -->0<!-- -->건 판정");
  });
});

describe("CompanyForm: 본사 시·군·구", () => {
  const render = (p: typeof profile) =>
    renderToString(
      <AppInfoProvider value={{ mode: "live", collectedAt: null, authAvailable: true, aiConfigured: false, email: null }}>
        <ToastProvider>
          <WorkspaceProvider init={{ profile: p, customized: true, watchlist: [] }} demoProfile={profile} signedIn={false} mode="live" liveAvailable>
            <CompanyForm bids={packBids([])} now={NOW.toISOString()} knownLicenses={[]} knownDpProducts={[]} />
          </WorkspaceProvider>
        </ToastProvider>
      </AppInfoProvider>,
    );

  it("lists the 시·군·구 of the chosen 시·도 and selects the saved one", () => {
    const html = render({ ...profile, region: "경기", district: "부천시" });
    expect(html).toContain('id="district"');
    expect(html).toMatch(/<option value="부천시" selected="">부천시<\/option>/);
    expect(html).toContain("수원시");
    expect(html).not.toContain(">해운대구<");
  });

  it("is disabled for 세종, which has no 시·군·구", () => {
    const html = render({ ...profile, region: "세종", district: "" });
    expect(html).toMatch(/<select id="district"[^>]*disabled=""/);
    expect(html).toContain("해당 없음");
  });
});

describe("CompanyForm: 공통 참가자격 확인", () => {
  it("shows one checkbox per declaration, checked as the profile says", () => {
    const some = { ...profile, declarations: ["disqualification" as const] };
    const html = renderToString(
      <AppInfoProvider value={{ mode: "live", collectedAt: null, authAvailable: true, aiConfigured: false, email: null }}>
        <ToastProvider>
          <WorkspaceProvider init={{ profile: some, customized: true, watchlist: [] }} demoProfile={profile} signedIn={false} mode="live" liveAvailable>
            <CompanyForm bids={packBids([])} now={NOW.toISOString()} knownLicenses={[]} knownDpProducts={[]} />
          </WorkspaceProvider>
        </ToastProvider>
      </AppInfoProvider>,
    );
    expect(html).toContain("공통 참가자격 확인");
    for (const id of ["declare-registration", "declare-disqualification", "declare-conglomerate"]) expect(html).toContain(`id="${id}"`);
    expect(html).toMatch(/id="declare-disqualification" checked=""/);
    expect(html).not.toMatch(/id="declare-registration" checked=""/);
    expect(html).toContain("나라장터(조달청) 입찰참가자격 등록을 마쳤습니다.");
  });

  it("says under the 대기업 box that a 중견·대기업 profile is checked notice by notice", () => {
    const large = { ...profile, size: "large" as const, declarations: ["conglomerate" as const] };
    const html = renderToString(
      <AppInfoProvider value={{ mode: "live", collectedAt: null, authAvailable: true, aiConfigured: false, email: null }}>
        <ToastProvider>
          <WorkspaceProvider init={{ profile: large, customized: true, watchlist: [] }} demoProfile={profile} signedIn={false} mode="live" liveAvailable>
            <CompanyForm bids={packBids([])} now={NOW.toISOString()} knownLicenses={[]} knownDpProducts={[]} />
          </WorkspaceProvider>
        </ToastProvider>
      </AppInfoProvider>,
    );
    expect(html).toContain("이 항목과 상관없이 대기업 참여 제한은 공고마다 확인필요로 남습니다.");
  });

  const DEMO_NOTE = "데모 회사는 세 항목을 모두 확인한 것으로 보고 판정합니다.";
  const demoForm = (bids: Bid[] = [], signedIn = true) =>
    renderToString(
      <AppInfoProvider value={{ mode: "live", collectedAt: null, authAvailable: true, aiConfigured: false, email: signedIn ? "a@example.com" : null }}>
        <ToastProvider>
          <WorkspaceProvider init={{ profile, customized: false, watchlist: [] }} demoProfile={profile} signedIn={signedIn} mode="live" liveAvailable>
            <CompanyForm bids={packBids(bids)} now={NOW.toISOString()} knownLicenses={[]} knownDpProducts={[]} />
          </WorkspaceProvider>
        </ToastProvider>
      </AppInfoProvider>,
    );

  it("a new account starts from the demo company with every box unticked, though the demo is judged as confirmed", () => {
    // The demo company confirms all three (lib/demo); the form must not hand that to a real company.
    expect(profile.declarations).toHaveLength(3);
    for (const signedIn of [true, false]) {
      const html = demoForm([], signedIn);
      expect(html).toContain('id="declare-registration"');
      expect(html).not.toMatch(/id="declare-[a-z]+" checked=""/);
      expect(html).toContain(DEMO_NOTE);
      expect(html).toContain('aria-describedby="declare-hint declare-demo"');
      // Unticked boxes alone are not an edit: nothing to save or undo yet.
      expect(html).toMatch(/<button type="submit" class="btn btn--accent" disabled="">/);
    }
  });

  it("previews what saving the unticked demo form would change", () => {
    const general = (clause: "registration" | "disqualification" | "conglomerate") => ({
      id: `g-${clause}`,
      title: clause,
      rule: { type: "general" as const, clause },
      source: { kind: "attachment" as const, label: "입찰공고문", quote: "" },
    });
    const bid = listBid(
      liveBid({
        requirementsStatus: "extracted",
        requirements: [...liveBid().requirements, general("registration"), general("disqualification"), general("conglomerate")],
      }),
    );
    const html = demoForm([bid]);
    // 저장 전 (the feed now): 참여가능 1. This form, unticked: 확인필요 1.
    expect(html).toMatch(/참여가능<\/dt><dd><span class="num">0<\/span><span class="delta is-down">-1<\/span>/);
    expect(html).toMatch(/확인필요<\/dt><dd><span class="num">1<\/span><span class="delta is-up">\+1<\/span>/);
  });

  it("a saved profile keeps exactly its own boxes and shows no demo note", () => {
    const own = { ...profile, companyName: "㈜우리", declarations: ["registration" as const, "conglomerate" as const] };
    const html = renderToString(
      <AppInfoProvider value={{ mode: "live", collectedAt: null, authAvailable: true, aiConfigured: false, email: "a@example.com" }}>
        <ToastProvider>
          <WorkspaceProvider init={{ profile: own, customized: true, watchlist: [] }} demoProfile={profile} signedIn mode="live" liveAvailable>
            <CompanyForm bids={packBids([])} now={NOW.toISOString()} knownLicenses={[]} knownDpProducts={[]} />
          </WorkspaceProvider>
        </ToastProvider>
      </AppInfoProvider>,
    );
    expect(html).toMatch(/id="declare-registration" checked=""/);
    expect(html).toMatch(/id="declare-conglomerate" checked=""/);
    expect(html).not.toMatch(/id="declare-disqualification" checked=""/);
    expect(html).not.toContain(DEMO_NOTE);
    expect(html).toContain('aria-describedby="declare-hint"');
  });

  it("formStart clears the boxes only while the form edits the demo profile", () => {
    const start = formStart(profile, false);
    expect(start.declarations).toEqual([]);
    expect({ ...start, declarations: profile.declarations }).toEqual(profile);
    expect(formStart(profile, true)).toBe(profile);
  });
});

describe("LoadFailed", () => {
  it("offers a plain reload link and says nothing was lost", () => {
    const html = renderToString(
      <LoadFailed eyebrow="오늘 공고" title="공고를 불러오지 못했어요" lede="수집한 공고가 없어진 것은 아니니 잠시 뒤 다시 시도해 주세요." retryHref="/" />,
    );
    expect(html).toContain('<a href="/" class="btn btn--accent">');
    expect(html).toContain("다시 시도");
    expect(html).toContain("없어진 것은 아니니");
    expect(html).not.toContain("btn--ghost");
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

describe("attachments the extraction job could not read", () => {
  const unreadMarker = {
    id: "x-unread",
    title: "읽지 못한 첨부 문서",
    rule: { type: "manual" as const, reason: "첨부 문서 일부를 자동으로 읽지 못함. 해당 문서의 참가자격 확인" },
    source: { kind: "attachment" as const, label: "첨부 문서", quote: "자동으로 읽지 못한 첨부: 규격서.pdf, 첨부.zip" },
  };
  const bid = liveBid({
    requirementsStatus: "extracted",
    attachments: [
      { name: "입찰공고문.hwpx", url: "https://www.g2b.go.kr/file/1" },
      { name: "규격서.pdf", url: "https://www.g2b.go.kr/file/2" },
      { name: "첨부.zip", url: "https://www.g2b.go.kr/file/3" },
      { name: "제안요청서.pdf", url: "https://www.g2b.go.kr/file/4" },
    ],
    attachmentReads: [
      { name: "입찰공고문.hwpx", url: "https://www.g2b.go.kr/file/1", state: "read" },
      { name: "규격서.pdf", url: "https://www.g2b.go.kr/file/2", state: "unread", reason: "스캔한 이미지 문서라 글자를 읽지 못함" },
      { name: "첨부.zip", url: "https://www.g2b.go.kr/file/3", state: "unread", reason: "압축 파일은 자동으로 읽지 않음" },
      { name: "제안요청서.pdf", url: "https://www.g2b.go.kr/file/4", state: "partial", reason: "길어서 앞부분만 읽음" },
    ],
    requirements: [...liveBid().requirements, unreadMarker],
  });

  it("names each unread file with its reason and a link, in the check and in the attachment list", () => {
    const html = text(renderToString(wrap(<BidDetail bid={bid} now={NOW.toISOString()} />)));
    noJunk(html);
    expect(html).toContain("4개 중 2개는 자동으로 읽지 못했어요");
    expect(html).toContain("읽지 못함 · 스캔한 이미지 문서라 글자를 읽지 못함");
    expect(html).toContain("읽지 못함 · 압축 파일은 자동으로 읽지 않음");
    expect(html).toContain("일부만 분석 · 길어서 앞부분만 읽음");
    expect(html).toContain("자동 분석함");
    // The check lists the files themselves instead of a one-line quote.
    const check = html.slice(html.indexOf("읽지 못한 첨부 문서"), html.indexOf("경쟁 환경"));
    expect(check).toContain('aria-label="자동으로 읽지 못한 첨부"');
    expect(check).toContain('href="https://www.g2b.go.kr/file/2"');
    expect(check).toContain("스캔한 이미지 문서라 글자를 읽지 못함");
    expect(check).not.toContain("제안요청서.pdf");
    expect(check).not.toContain("자동으로 읽지 못한 첨부: 규격서.pdf");
  });

  it("shows no reading where the job has not run, and keeps the old quote", () => {
    const html = text(renderToString(wrap(<BidDetail bid={{ ...bid, attachmentReads: undefined }} now={NOW.toISOString()} />)));
    expect(html).not.toContain("자동으로 읽지 못했어요");
    expect(html).not.toContain("자동 분석함");
    expect(html).toContain("자동으로 읽지 못한 첨부: 규격서.pdf, 첨부.zip");
  });
});

describe("words said once", () => {
  it("does not repeat 확인 필요 after a title that already ends with it", () => {
    expect(needsCheckLabel("기술지원확약서 확인 필요")).toBe("기술지원확약서 확인 필요");
    expect(needsCheckLabel("수행 실적 요건 없음 확인필요")).toBe("수행 실적 요건 없음 확인 필요");
    expect(needsCheckLabel("공통 참가자격 확인")).toBe("공통 참가자격 확인 필요");
    expect(needsCheckLabel("직접생산확인")).toBe("직접생산확인 확인 필요");
    expect(titleStem("확인 필요")).toBe("확인 필요");

    const m = matchBid(
      liveBid({
        requirementsStatus: "extracted",
        requirements: [
          {
            id: "x-manual",
            title: "기술지원확약서 확인 필요",
            rule: { type: "manual", reason: "제조사 기술지원확약서 제출" },
            source: { kind: "attachment", label: "공고문.hwp", quote: "제조사의 기술지원확약서를 제출하여야 함." },
          },
        ],
      }),
      profile,
      NOW,
    );
    const card = text(renderToString(wrap(<BidCard match={m} watched={false} onToggleWatch={() => {}} companyName={profile.companyName} now={NOW.toISOString()} />)));
    expect(card).toContain("기술지원확약서 확인 필요");
    expect(card).not.toMatch(/확인 필요\s*확인 필요/);
    expect(memoOpinion(m, profile)).not.toContain("확인 필요는");
  });

  it("lists 유사 수행 실적 once in a draft when the profile has no matching record", () => {
    const none = { ...profile, records: [] };
    for (const method of ["negotiation", "other"] as const) {
      const draft = templateDraft(matchBid(liveBid({ method }), none, NOW), none);
      expect(draft.match(/유사 수행 실적/g)).toHaveLength(1);
      expect(draft).toContain("공고와 관련된 실적(회사 프로필의 수행 실적에서 찾지 못함)");
    }
  });

  it("prints the simulator's result sentence once on the page", () => {
    const html = text(renderToString(wrap(<BidDetail bid={liveBid({ method: "negotiation" })} now={NOW.toISOString()} />)));
    const sentence = /가격점수가 [\d.]+점 (높|낮)습니다/g;
    expect(html.match(sentence)).toHaveLength(1);
    const qual = text(renderToString(wrap(<BidDetail bid={liveBid({ method: "qualification", estPrice: 90_000_000 })} now={NOW.toISOString()} />)));
    expect(qual.match(/하한가 이상일 확률/g)).toHaveLength(1);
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

  it("marks assumed 기초금액, 낙찰하한율 and 배점 as assumed, and the notice's 배점 as given", () => {
    const qual = matchBid(liveBid({ method: "qualification", estPrice: 90_000_000 }), profile, NOW);
    const memo = templateDraft(qual, profile);
    expect(memo).toContain("(미확인, 추정가격 × 1.1로 가정)");
    expect(memo).toContain("(공고에 없어 가정)");
    expect(templateDraft(matchBid(liveBid({ method: "qualification", estPrice: 90_000_000, lowerRate: 87.745 }), profile, NOW), profile)).not.toContain(
      "(공고에 없어 가정)",
    );

    const techScores = [{ winner: 85, runnerUp: 84.5 }];
    const assumed = memoOpinion(matchBid(liveBid({ method: "negotiation", competition: { techScores } }), profile, NOW), profile);
    expect(assumed).toContain("가격점수(배점 10점 가정)");
    const given = matchBid(liveBid({ method: "negotiation", ratio: { tech: 80, price: 20 }, competition: { techScores } }), profile, NOW);
    expect(memoOpinion(given, profile)).toContain("가격점수(배점 20점)");
    expect(memoMarkdown(given, profile, "의견", "입찰-2026-4567", NOW)).toContain("기술 80 : 가격 20");
  });
});

describe("품의서: 투찰 기준(안)과 준비 일정", () => {
  it("carries the 적격심사 투찰금액 from the calculator, else its starting amount", () => {
    const bid = liveBid({ method: "qualification", estPrice: 90_000_000, basePrice: 100_000_000, lowerRate: 87.745, localGov: false });
    const chosen = memoBidLine(bid, { amount: 88_000_000 })!;
    expect(chosen).toContain("투찰금액 88,000,000원");
    expect(chosen).toContain("기초금액 대비 88.000%");
    expect(chosen).toContain("낙찰하한가 범위");
    expect(chosen).not.toContain("가정");
    // The calculator starts at 기초금액 × 100% × 낙찰하한율, rounded up to 1,000원.
    expect(memoBidLine(bid)).toContain("투찰금액 87,745,000원");
    const memo = memoMarkdown(matchBid(bid, profile, NOW), profile, "의견", "입찰-2026-4567", NOW, { amount: 88_000_000 });
    expect(memo).toContain("| 투찰 기준(안) | 투찰금액 88,000,000원");
    noJunk(memo);
  });

  it("says when the 기초금액 or 낙찰하한율 behind the amount is assumed", () => {
    const line = memoBidLine(liveBid({ method: "qualification", estPrice: 90_000_000 }))!;
    expect(line).toContain("기초금액 미확인, 추정가격 × 1.1로 가정");
    expect(line).toContain("낙찰하한율 89.995% 가정");
  });

  it("carries the 협상 투찰률, with an amount only when 추정가격 is known", () => {
    expect(memoBidLine(liveBid({ method: "negotiation", estPrice: 100_000_000 }), { rate: 90 })).toBe(
      "투찰률 90.0% · 투찰금액 약 9,000만원 (추정가격 기준, 부가세 제외)",
    );
    expect(memoBidLine(liveBid({ method: "negotiation" }))).toBe("투찰률 92.0% (추정가격 미공개라 금액은 계산하지 않음)");
  });

  it("has no 투찰 기준 without a price to propose", () => {
    expect(memoBidLine(liveBid({ method: "other", estPrice: 90_000_000 }))).toBeNull();
    expect(memoBidLine(liveBid({ method: "qualification" }))).toBeNull();
    expect(memoMarkdown(matchBid(liveBid(), profile, NOW), profile, "의견", "입찰-2026-4567", NOW)).not.toContain("투찰 기준(안)");
  });

  it("counts internal deadlines back from the close in business days, after the notice's 질의 마감", () => {
    // Close Fri 2026-12-11 10:00 KST.
    const bid = liveBid({
      method: "negotiation",
      questionAt: "2026-12-04T08:00:00.000Z",
      closeAt: "2026-12-11T01:00:00.000Z",
      openAt: "2026-12-11T02:00:00.000Z",
    });
    const rows = memoSchedule(bid, NOW).map((s) => [s.label, s.at, s.source]);
    expect(rows).toEqual([
      ["질의 마감", "2026-12-04T08:00:00.000Z", "공고"],
      ["제안서 최종본 완성", "2026-12-08T09:00:00.000Z", "권장"],
      ["참여 결재 완료", "2026-12-09T09:00:00.000Z", "권장"],
      ["전자입찰서 제출(마감 당일 접속 지연 대비)", "2026-12-10T09:00:00.000Z", "권장"],
      ["제안서·입찰 마감", "2026-12-11T01:00:00.000Z", "공고"],
      ["개찰", "2026-12-11T02:00:00.000Z", "공고"],
      ["제안서 평가·협상", "2026-12-15T15:00:00.000Z", "예상"],
    ]);
    // Suggested deadlines already past are left out.
    const late = memoSchedule(bid, new Date("2026-12-09T12:00:00Z")).filter((s) => s.source === "권장").map((s) => s.label);
    expect(late).toEqual(["전자입찰서 제출(마감 당일 접속 지연 대비)"]);
    const memo = memoMarkdown(matchBid(bid, profile, NOW), profile, "의견", "입찰-2026-4567", NOW);
    expect(memo).toContain("## 준비 일정");
    expect(memo).toContain("- 참여 결재 완료: 2026.12.09 18:00 · 권장");
  });

  it("skips weekends and 공휴일 when counting back", () => {
    // Close Mon 2026-12-28 10:00 KST: Fri 12-25 is 성탄절, so 결재 is Wed 12-23 and 제출 Thu 12-24.
    const bid = liveBid({ method: "qualification", closeAt: "2026-12-28T01:00:00.000Z", openAt: "2026-12-28T02:00:00.000Z" });
    const at = Object.fromEntries(memoSchedule(bid, NOW).map((s) => [s.label, s.at]));
    expect(at["참여 결재 완료"]).toBe("2026-12-23T09:00:00.000Z");
    expect(at["전자입찰서 제출(마감 당일 접속 지연 대비)"]).toBe("2026-12-24T09:00:00.000Z");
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
    // Saved before declarations existed: confirms nothing, though the demo template confirms all three.
    expect(profile.declarations).toHaveLength(3);
    expect(p!.declarations).toEqual([]);
    expect(normalizeProfile({ companyName: "우리 회사" }, profile)!.declarations).toEqual([]);
    expect(normalizeProfile({ declarations: ["conglomerate", "nope", "registration"] }, profile)!.declarations).toEqual(["registration", "conglomerate"]);
    expect(normalizeProfile("nope", profile)).toBeNull();
    expect(normalizeWatchlist(["b01", 2, "b01"])).toEqual(["b01"]);
    expect(normalizeWatchlist({})).toBeNull();
  });
});

describe("사전규격 검색·필터·회사 대조", () => {
  it("의견 접수 중인 사전규격을 단계별 건수와 회사와 맞는 점과 함께 보여 준다", () => {
    const all = getDemoData(NOW).prespecs;
    const html = text(renderToString(wrap(<PrespecsView prespecs={all} now={NOW.toISOString()} />)));
    expect(html).toContain("사업명, 기관, 등록번호로 찾기");
    expect(html).toContain("의견 접수 중");
    expect(html).toContain("본공고 전환");
    expect(html).toContain("한빛도 도민참여 플랫폼 유지관리");
    // 본공고로 전환된 것은 기본 단계(의견 접수 중)에 나오지 않는다.
    expect(html).not.toContain("솔빛교육청 학사행정시스템");
    expect(html).toMatch(/관심 키워드 유지관리/);
    expect(html).toContain("희망 금액대");
  });

  it("조기경보 칸에도 회사와 맞는 점을 표시한다", () => {
    const open = getDemoData(NOW).prespecs.filter((p) => p.linkedBidIds.length === 0);
    const html = text(renderToString(wrap(<TodayView bids={packBids([])} prespecs={open} now={NOW.toISOString()} />)));
    expect(html).toContain("사전규격 조기경보");
    expect(html).toMatch(/tag--fit/);
  });
});

describe("준비할 서류와 평가 항목", () => {
  const manual = (id: string, title: string, reason: string, quote: string) => ({
    id,
    title,
    rule: { type: "manual" as const, reason },
    source: { kind: "attachment" as const, label: "입찰공고문", quote },
  });
  const bid = liveBid({
    requirementsStatus: "extracted",
    requirements: [
      ...liveBid().requirements,
      manual("doc", "제조사 기술지원확약서", "확약서 발급 가능 여부 확인", "제조사의 기술지원확약서를 계약체결 시 제출"),
      manual("pledge", "청렴계약이행서약서 제출", "서약서 제출 여부 확인", "청렴계약이행서약서를 제출하여야 입찰에 참가할 수 있음"),
      manual("aside", "수행 실적", "평가 항목의 실적은 배점 기준이므로 참가자격이 아님.", "최근 3년 유사사업 실적"),
    ],
  });

  it("lists documents and pledges under 준비할 서류 and evaluation items apart", () => {
    const html = text(renderToString(wrap(<BidDetail bid={bid} now={NOW.toISOString()} />)));
    noJunk(html);
    const main = html.slice(html.indexOf("판정 근거"), html.indexOf("준비할 서류"));
    expect(main).toContain("업종(면허) 제한");
    expect(main).not.toContain("제조사 기술지원확약서");
    const docs = html.slice(html.indexOf("준비할 서류"), html.indexOf("참가자격이 아닌 항목"));
    expect(docs).toContain("제조사 기술지원확약서");
    expect(docs).toContain("확인필요");
    expect(docs).toContain("청렴계약이행서약서 제출");
    expect(docs).toContain("제출");
    expect(html).toContain("참가자격이 아닌 항목 1개");
    expect(html.slice(html.indexOf("참가자격이 아닌 항목"))).toContain("평가 항목");
    // The pledge and the evaluation item are not counted in the verdict.
    expect(html).toContain("2개 항목 · 충족 1 · 확인필요 1 · 미충족 0");
  });

  it("puts the pledges in the approval memo", () => {
    const md = memoMarkdown(matchBid(bid, profile, NOW), profile, "검토 의견", "기획-1", NOW);
    expect(md).toContain("## 제출할 서약·확약서\n- 청렴계약이행서약서 제출");
    expect(md).not.toContain("- 수행 실적");
  });
});

describe("SW 분류 근거", () => {
  const titleOnly = liveBid({ id: "R26BK07000001-000", no: "R26BK07000001", title: "주차관제시스템 구축", swReasons: ["공고명 '시스템 구축'"] });
  const flagged = liveBid({ id: "R26BK07000002-000", no: "R26BK07000002", title: "정보시스템 유지관리", swReasons: ["정보화사업", "업종 1468"] });

  it("tags a notice counted as SW only by its title and offers to hide those from the feed", () => {
    const html = text(renderToString(wrap(<TodayView bids={packBids([listBid(titleOnly), listBid(flagged)])} prespecs={[]} now={NOW.toISOString()} />)));
    noJunk(html);
    expect(html).toMatch(/공고명으로만 SW로 분류한 공고 숨기기 <span class="num">1건<\/span>/);
    expect(html.match(/공고명으로만 SW 분류</g)?.length).toBe(1);
    // Shown by default: both cards are in the feed.
    expect(html).toContain("주차관제시스템 구축");
    expect(html).toContain("정보시스템 유지관리");
  });

  it("offers no filter when no notice is title-only, and tags nothing when the reasons are unknown", () => {
    const html = text(renderToString(wrap(<TodayView bids={packBids([listBid(flagged), listBid(liveBid())])} prespecs={[]} now={NOW.toISOString()} />)));
    expect(html).not.toContain("숨기기");
    expect(html).not.toContain("공고명으로만");
  });

  it("lists the reasons on the detail page", () => {
    const strong = text(renderToString(wrap(<BidDetail bid={flagged} now={NOW.toISOString()} />)));
    expect(strong).toContain("SW 분류 근거");
    expect(strong).toContain("정보화사업 공고, 참가 업종 소프트웨어사업자(1468)");
    expect(strong).not.toContain("공고명으로만 분류");
    const weak = text(renderToString(wrap(<BidDetail bid={titleOnly} now={NOW.toISOString()} />)));
    expect(weak).toContain("공고명 &#x27;시스템 구축&#x27;");
    expect(weak).toContain("공고명으로만 분류");
    expect(text(renderToString(wrap(<BidDetail bid={liveBid()} now={NOW.toISOString()} />)))).not.toContain("SW 분류 근거");
  });
});
