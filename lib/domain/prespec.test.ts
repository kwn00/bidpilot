import { describe, expect, it } from "vitest";
import type { Prespec } from "./types";
import { inBand, isOurs, prespecFit, prespecStage, queryPrespecs, railPrespecs, type PrespecQuery } from "./prespec";

const NOW = new Date("2026-12-10T03:00:00Z");
const day = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

function pre(over: Partial<Prespec> = {}): Prespec {
  return {
    id: over.no ?? "R26BD00000001",
    source: "live",
    no: "R26BD00000001",
    title: "통합 홈페이지 유지관리",
    agency: "가나시청",
    estPrice: 200_000_000,
    postedAt: day(-3),
    opinionCloseAt: day(2),
    keywords: ["홈페이지", "유지관리"],
    highlights: [],
    linkedBidIds: [],
    specUrls: [],
    ...over,
  };
}

const profile = {
  interests: ["홈페이지", "정보 시스템"],
  excludes: ["하드웨어"],
  amountMin: 50_000_000,
  amountMax: 300_000_000,
  records: [{ id: "r1", title: "민원 포털 운영", agency: "다라구청", amount: 100_000_000, year: 2025, keywords: [] }],
};

const base: PrespecQuery = { stage: "open", q: "", band: "all", oursOnly: false, sort: "deadline" };

describe("사전규격 단계", () => {
  it("본공고와 이어진 것은 전환, 아니면 의견 마감 시각으로 나눈다", () => {
    expect(prespecStage(pre(), NOW)).toBe("open");
    expect(prespecStage(pre({ opinionCloseAt: day(-1) }), NOW)).toBe("waiting");
    expect(prespecStage(pre({ opinionCloseAt: day(2), linkedBidIds: ["b1"] }), NOW)).toBe("converted");
  });
});

describe("사전규격과 회사 프로필 대조", () => {
  it("관심 키워드를 공고 키워드와 제목(띄어쓰기 무시)에서 찾는다", () => {
    expect(prespecFit(pre(), profile).hits).toEqual(["홈페이지"]);
    const f = prespecFit(pre({ title: "통합정보시스템 기능개선", keywords: [] }), profile);
    expect(f.hits).toEqual(["정보 시스템"]);
    expect(isOurs(f)).toBe(true);
  });

  it("희망 금액대는 금액이 없으면 판단하지 않는다", () => {
    expect(prespecFit(pre(), profile).inRange).toBe(true);
    expect(prespecFit(pre({ estPrice: 900_000_000 }), profile).inRange).toBe(false);
    expect(prespecFit(pre({ estPrice: null }), profile).inRange).toBeNull();
  });

  it("수행 실적 기관과 같으면 표시하고, 제외 키워드가 있으면 회사 것이 아니다", () => {
    const agency = prespecFit(pre({ title: "전산 장비 운영", keywords: [], agency: "다라구청" }), profile);
    expect(agency.sameAgency).toBe(true);
    expect(isOurs(agency)).toBe(true);
    const excluded = prespecFit(pre({ title: "홈페이지 서버 하드웨어 교체" }), profile);
    expect(excluded.excludedBy).toBe("하드웨어");
    expect(isOurs(excluded)).toBe(false);
  });

  it("금액 구간", () => {
    const f = prespecFit(pre(), profile);
    expect(inBand(pre({ estPrice: 90_000_000 }), "lt1", f)).toBe(true);
    expect(inBand(pre({ estPrice: 100_000_000 }), "1to5", f)).toBe(true);
    expect(inBand(pre({ estPrice: 500_000_000 }), "gte5", f)).toBe(true);
    expect(inBand(pre({ estPrice: null }), "lt1", f)).toBe(false);
    expect(inBand(pre({ estPrice: null }), "all", f)).toBe(true);
  });
});

describe("사전규격 목록 조회", () => {
  const list = [
    pre({ no: "A", title: "학사 시스템 고도화", keywords: ["교육", "고도화"], opinionCloseAt: day(1), estPrice: 600_000_000 }),
    pre({ no: "B", title: "통합 홈페이지 유지관리", opinionCloseAt: day(3) }),
    pre({ no: "C", title: "청사 하드웨어 교체", keywords: ["하드웨어"], opinionCloseAt: day(2) }),
    pre({ no: "D", title: "민원 포털 개선", agency: "다라구청", keywords: ["민원", "포털"], opinionCloseAt: day(-2) }),
    pre({ no: "E", title: "데이터 구축", keywords: ["데이터"], linkedBidIds: ["b9"] }),
  ];

  it("단계별 건수와 제외 키워드로 숨긴 건수를 센다", () => {
    const r = queryPrespecs(list, profile, base, NOW);
    expect(r.counts).toEqual({ open: 2, waiting: 1, converted: 1 });
    expect(r.hidden).toBe(1);
    expect(r.rows.map((x) => x.p.no)).toEqual(["A", "B"]);
  });

  it("검색은 사업명·기관·등록번호에서, 띄어쓰기 없이 찾는다", () => {
    expect(queryPrespecs(list, profile, { ...base, q: "홈 페이지" }, NOW).rows.map((x) => x.p.no)).toEqual(["B"]);
    expect(queryPrespecs(list, profile, { ...base, stage: "waiting", q: "다라구" }, NOW).rows.map((x) => x.p.no)).toEqual(["D"]);
  });

  it("회사와 맞는 것만, 금액대, 정렬", () => {
    expect(queryPrespecs(list, profile, { ...base, oursOnly: true }, NOW).rows.map((x) => x.p.no)).toEqual(["B"]);
    expect(queryPrespecs(list, profile, { ...base, band: "range" }, NOW).rows.map((x) => x.p.no)).toEqual(["B"]);
    expect(queryPrespecs(list, profile, { ...base, sort: "fit" }, NOW).rows.map((x) => x.p.no)).toEqual(["B", "A"]);
    expect(queryPrespecs(list, profile, { ...base, sort: "price" }, NOW).rows.map((x) => x.p.no)).toEqual(["A", "B"]);
  });

  it("의견 마감이 지난 단계는 최근 마감부터 보인다", () => {
    const closed = [pre({ no: "X", opinionCloseAt: day(-5) }), pre({ no: "Y", opinionCloseAt: day(-1) })];
    expect(queryPrespecs(closed, profile, { ...base, stage: "waiting" }, NOW).rows.map((x) => x.p.no)).toEqual(["Y", "X"]);
  });
});

describe("오늘 화면 조기경보", () => {
  it("회사와 맞는 사전규격을 먼저, 그 안에서는 받은 순서(의견 마감순)를 지킨다", () => {
    const open = [
      pre({ no: "1", title: "청사 하드웨어 교체", keywords: ["하드웨어"] }),
      pre({ no: "2", title: "학사 시스템 고도화", keywords: ["교육"] }),
      pre({ no: "3", title: "누리집 유지관리", keywords: ["홈페이지"] }),
      pre({ no: "4", title: "통합 홈페이지 개편" }),
    ];
    expect(railPrespecs(open, profile, 3).map((x) => x.p.no)).toEqual(["3", "4", "2"]);
  });
});
