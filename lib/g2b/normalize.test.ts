import { describe, expect, it } from "vitest";
import { bidFromRow } from "../db/mappers";
import { matchBid } from "../domain/match";
import { getDemoData } from "../demo";
import type { BidRow } from "../db/types";
import type { Requirement } from "../domain/types";
import {
  attachmentsFromItem,
  classifySw,
  contractMethod,
  deriveKeywords,
  groupByNotice,
  isLocalGovName,
  licenseRequirements,
  mapRegionNames,
  noticeKey,
  normalizeBid,
  parseKst,
  type NoticeFacts,
} from "./normalize";
import {
  ITEM_CANCELLED,
  ITEM_NEGOTIATION,
  ITEM_NOT_SW,
  ITEM_QUALIFICATION_CHANGED,
  ITEM_SW_BY_LICENSE,
  LICENSE_ROWS,
  REGION_ROWS,
} from "./__fixtures__/g2b";
import type { G2bItem } from "./envelope";

const NOW = new Date("2026-11-30T05:35:00Z");
const licenses = groupByNotice(LICENSE_ROWS);
const regions = groupByNotice(REGION_ROWS);

function facts(item: G2bItem, covered = true): NoticeFacts {
  const k = noticeKey(item)!;
  return { licenseRows: licenses.get(k), licenseCovered: covered, regionRows: regions.get(k), regionCovered: covered };
}

function normalize(item: G2bItem, covered = true) {
  const n = normalizeBid(item, facts(item, covered), NOW);
  if (!n) throw new Error("not normalized");
  return n;
}

const reqs = (n: ReturnType<typeof normalize>) => n.row.requirements as unknown as Requirement[];

describe("parseKst", () => {
  it("reads nara timestamps as Korean time", () => {
    expect(parseKst("2026-12-09 10:00:00")).toBe("2026-12-09T01:00:00.000Z");
    expect(parseKst("2026-12-09 10:00")).toBe("2026-12-09T01:00:00.000Z");
    expect(parseKst("2026/12/09 10:00")).toBe("2026-12-09T01:00:00.000Z");
    expect(parseKst("202612091000")).toBe("2026-12-09T01:00:00.000Z");
    expect(parseKst("2026-12-09")).toBe("2026-12-08T15:00:00.000Z");
  });

  it("rejects garbage and impossible dates", () => {
    expect(parseKst("")).toBeNull();
    expect(parseKst("미정")).toBeNull();
    expect(parseKst("2026-02-30 10:00:00")).toBeNull();
  });
});

describe("contract method", () => {
  it("maps 협상 / 적격 / everything else", () => {
    expect(contractMethod("제한경쟁", "협상에의한계약")).toBe("negotiation");
    expect(contractMethod("협상에 의한 계약", undefined)).toBe("negotiation");
    expect(contractMethod("일반경쟁", "적격심사(용역)")).toBe("qualification");
    expect(contractMethod("제한경쟁", "2단계 경쟁")).toBe("other");
    expect(contractMethod(undefined, undefined)).toBe("other");
  });
});

describe("local government heuristic", () => {
  it.each([
    "경기도 수원시",
    "서울특별시",
    "서울특별시 강남구",
    "부산광역시교육청",
    "강원특별자치도",
    "세종특별자치시",
    "충청남도 홍성군",
    "홍성군청",
    "경상남도교육청 창원교육지원청",
    "서울교통공사",
    "부산시설공단",
    "인천광역시의회",
  ])("%s is local", (name) => expect(isLocalGovName(name)).toBe(true));

  it.each([
    "조달청 서울지방조달청",
    "국토교통부 국토지리정보원",
    "한국농어촌공사",
    "한국관광공사",
    "한국환경공단",
    "공군 군수사령부",
    "육군 제00사단",
    "국민건강보험공단",
    "과학기술정보통신부",
    "",
  ])("%s is not local", (name) => expect(isLocalGovName(name)).toBe(false));
});

describe("region mapping", () => {
  it("maps 시·도 names to the domain short names", () => {
    expect(mapRegionNames(["서울특별시"])).toEqual(["서울"]);
    expect(mapRegionNames(["경기도", "강원특별자치도"])).toEqual(["경기", "강원"]);
    expect(mapRegionNames(["전남광주통합특별시"])).toEqual(["전남광주"]);
  });

  it("joins 광주광역시 + 전라남도 into 전남광주, keeps one half as written", () => {
    expect(mapRegionNames(["광주광역시", "전라남도"])).toEqual(["전남광주"]);
    expect(mapRegionNames(["광주광역시"])).toEqual(["광주광역시"]);
    expect(mapRegionNames(["전라남도"])).toEqual(["전라남도"]);
  });

  it("keeps 시·군 level names as written and treats none / 전국 as nationwide", () => {
    expect(mapRegionNames(["경기도 수원시"])).toEqual(["경기도 수원시"]);
    expect(mapRegionNames([])).toBe("nationwide");
    expect(mapRegionNames(["전국"])).toBe("nationwide");
  });
});

describe("SW filter", () => {
  it("keeps 정보화사업, SW titles and 1468 licenses; drops the rest", () => {
    expect(classifySw(ITEM_NEGOTIATION, []).reasons).toContain("정보화사업");
    expect(classifySw(ITEM_QUALIFICATION_CHANGED, []).isSw).toBe(true);
    expect(classifySw(ITEM_SW_BY_LICENSE, []).isSw).toBe(false);
    expect(classifySw(ITEM_SW_BY_LICENSE, ["1468"]).isSw).toBe(true);
    expect(normalize(ITEM_SW_BY_LICENSE).sw.isSw).toBe(true);
    expect(normalize(ITEM_NOT_SW).sw.isSw).toBe(false);
  });
});

describe("SW filter: facility maintenance", () => {
  const t = (title: string, codes: string[] = []) => classifySw({ bidNtceNm: title }, codes).isSw;
  it("drops facility work whose only SW word is 유지관리/유지보수", () => {
    expect(t("청사 시설물 유지관리 용역")).toBe(false);
    expect(t("승강기 유지보수 용역")).toBe(false);
    expect(t("청사 시설물 유지관리 용역", ["1468"])).toBe(true);
  });
  it("keeps SW maintenance and other SW words", () => {
    expect(t("홈페이지 유지관리 용역")).toBe(true);
    expect(t("정보시스템 유지보수")).toBe(true);
    expect(t("도로 데이터 구축 용역")).toBe(true);
    expect(t("통합관제센터 유지관리")).toBe(true);
  });
});

describe("SW filter: title terms added in the 2026-11-30 review", () => {
  const sw = (title: string) => classifySw({ bidNtceNm: title }, []);
  it.each([
    ["AI 기반 민원 상담 서비스 구축", "AI"],
    ["생성형AI 도입 컨설팅", "AI"],
    ["ICT 융합 스마트팜 실증 용역", "ICT"],
    ["2027년 정보화전략계획(ISP) 수립 용역", "ISP"],
    ["차세대 학사행정 ISMP 수립", "ISMP"],
    ["행정정보 DB구축 용역", "DB"],
    ["DBMS 라이선스 및 기술지원", "DBMS"],
    ["도시계획 GIS 고도화", "GIS"],
    ["민원 안내 챗봇 운영", "챗봇"],
    ["학교 디지털 전환 컨설팅", "디지털"],
    ["학사관리 프로그램 개발", "프로그램"],
    ["정보통신 감리 용역", "정보통신"],
    ["정보보안 취약점 진단 용역", "정보보안"],
    ["사이버 보안관제 위탁 운영", "보안관제"],
    ["전자결재 연계 개선", "전자결재"],
    ["무인민원발급 키오스크 운영 용역", "키오스크"],
    ["문서중앙화 솔루션 도입", "솔루션"],
    ["메타버스 홍보관 조성 용역", "메타버스"],
    ["하천 디지털 트윈 구축", "디지털 트윈"],
    ["교통 빅데이터 분석 용역", "빅데이터"],
    ["행정 클라우드 전환 용역", "클라우드"],
  ])("keeps %s (%s)", (title, word) => {
    const c = sw(title);
    expect(c.isSw).toBe(true);
    expect(c.reasons.join(" ")).toContain(word);
  });

  it.each(["청사 청소용역", "본관 경비용역", "직원 급식 위탁 운영", "AIR 필터 교체 용역", "KDB 협력 행사 대행", "SWAT 훈련장 조성"])("drops %s", (title) => {
    expect(sw(title).isSw).toBe(false);
  });

  it("counts 프로그램 / 디지털 only next to SW work; alone they are left to the 1468 check", () => {
    expect(sw("청소년 문화 프로그램 운영 용역")).toMatchObject({ isSw: false, ambiguous: true });
    expect(sw("디지털 성범죄 예방교육 용역")).toMatchObject({ isSw: false, ambiguous: true });
    expect(classifySw({ bidNtceNm: "청소년 문화 프로그램 운영 용역" }, ["1468"]).isSw).toBe(true);
  });

  it("marks titles that do not rule SW out as ambiguous, facility work as not", () => {
    expect(sw("[긴급] 2027년 업무환경 개선 용역").ambiguous).toBe(true);
    expect(sw("청사 시설물 유지관리 용역").ambiguous).toBe(true);
    expect(sw("청사 청소 및 경비 용역").ambiguous).toBe(false);
    expect(sw("홈페이지 유지관리 용역").ambiguous).toBe(false);
  });
});

describe("attachments", () => {
  it("pairs ntceSpecDocUrl with ntceSpecFileNm and skips empty slots", () => {
    expect(attachmentsFromItem(ITEM_NEGOTIATION)).toEqual([
      { name: "입찰공고문.hwpx", url: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=FIXTURE-1" },
      { name: "제안요청서.pdf", url: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=FIXTURE-2" },
    ]);
    expect(attachmentsFromItem({ ntceSpecDocUrl1: "javascript:alert(1)", ntceSpecFileNm1: "x" })).toEqual([]);
    expect(attachmentsFromItem({ ntceSpecDocUrl1: "https://a.example/f", ntceSpecDocUrl2: "https://a.example/f" })).toHaveLength(1);
  });
});

describe("license requirements", () => {
  it("one 업종 plus 허용업종 → one license rule", () => {
    const info = licenseRequirements(licenses.get("R26BK90000202-001"));
    expect(info.codes).toEqual(["1468", "0036"]);
    expect(info.requirements).toHaveLength(1);
    expect(info.requirements[0].rule).toEqual({ type: "license", anyOf: ["1468", "0036"] });
    expect(info.requirements[0].source).toEqual({
      kind: "api",
      label: "면허제한정보",
      quote: "소프트웨어사업자(컴퓨터관련서비스사업)/1468 · 허용업종: 정보통신공사업/0036",
    });
  });

  it("several restricted 업종 → also a manual item (확인필요)", () => {
    const info = licenseRequirements(licenses.get("R26BK90000404-000"));
    expect(info.requirements.map((r) => r.id)).toEqual(["license", "license-combo"]);
    expect(info.requirements[1].rule.type).toBe("manual");
  });

  it("no rows → no requirement; unreadable codes → manual", () => {
    expect(licenseRequirements([]).requirements).toEqual([]);
    const r = licenseRequirements([{ lcnsLmtNm: "업종 정보 없음" }]).requirements;
    expect(r).toHaveLength(1);
    expect(r[0].rule.type).toBe("manual");
  });
});

describe("normalizeBid", () => {
  it("maps a 협상 notice to a full row", () => {
    const n = normalize(ITEM_NEGOTIATION);
    expect(n.row).toMatchObject({
      id: "R26BK90000101-000",
      bid_no: "R26BK90000101",
      bid_ord: "000",
      title: "2027년 통합민원시스템 유지관리 용역",
      agency: "경기도 수원시",
      demand_agency: "경기도 수원시",
      work_type: "일반용역",
      is_sw: true,
      method: "negotiation",
      contract_method: "제한경쟁",
      award_method: "협상에의한계약",
      est_price: 181818182,
      budget: 200000000,
      lower_rate: null,
      local_gov: true,
      posted_at: "2026-11-29T01:12:00.000Z",
      close_at: "2026-12-09T01:00:00.000Z",
      open_at: "2026-12-09T02:00:00.000Z",
      changed_at: null,
      urgent: false,
      requirements_status: "api_only",
      summary: null,
      updated_at: NOW.toISOString(),
    });
    expect(n.row.notice_url).toContain("bidPbancNo=R26BK90000101");
    expect(n.row.keywords).toEqual(expect.arrayContaining(["유지관리", "민원"]));
    expect(n.prespecNo).toBe("R26BD90000011");
    expect(reqs(n).map((r) => [r.id, r.rule])).toEqual([
      ["license", { type: "license", anyOf: ["1468"] }],
      ["region", { type: "region", allowed: ["경기"] }],
    ]);
    expect(reqs(n)[1].source).toEqual({ kind: "api", label: "참가가능지역정보", quote: "경기도 소재 업체" });
  });

  it("maps a 적격심사 변경공고 with 낙찰하한율 and changed_at", () => {
    const n = normalize(ITEM_QUALIFICATION_CHANGED);
    expect(n.row).toMatchObject({
      id: "R26BK90000202-001",
      method: "qualification",
      lower_rate: 87.745,
      est_price: 90909091,
      local_gov: false,
      changed_at: "2026-11-29T07:40:12.000Z",
      change_reason: "입찰마감일시 연장",
      notice_kind: "변경공고",
    });
  });

  it("uses the list's 참가제한지역명 only as a fallback: the region counts as covered only when it was looked up", () => {
    const item = { ...ITEM_QUALIFICATION_CHANGED, prtcptLmtRgnNm: "서울특별시, 경기도" };
    const fallback = normalize(item, false);
    expect(reqs(fallback).find((r) => r.id === "region")).toMatchObject({ rule: { type: "region", allowed: ["서울", "경기"] }, source: { label: "입찰공고 참가제한지역" } });
    expect(fallback.covered.region).toBe(false);
    expect((fallback.row.raw as { region: unknown }).region).toBeNull();
    // Looked up (no rows for it): covered, so the list item may replace a stored one.
    expect(normalize(item).covered.region).toBe(true);
  });

  it("no region rows inside a covered window → nationwide; uncovered → no region item", () => {
    const covered = reqs(normalize(ITEM_QUALIFICATION_CHANGED)).find((r) => r.id === "region");
    expect(covered?.rule).toEqual({ type: "region", allowed: "nationwide" });
    const uncovered = normalize(ITEM_QUALIFICATION_CHANGED, false);
    expect(reqs(uncovered)).toEqual([]);
    expect(uncovered.covered).toEqual({ license: false, region: false });
  });

  it("marks 긴급 and 취소, keeps 0 원 as unknown, joins the 광주 + 전남 pair", () => {
    const urgent = normalize(ITEM_SW_BY_LICENSE);
    expect(urgent.row.urgent).toBe(true);
    expect(urgent.row.est_price).toBeNull();
    expect(urgent.row.method).toBe("other");
    expect(reqs(urgent).find((r) => r.id === "region")?.rule).toEqual({ type: "region", allowed: ["부산광역시 해운대구"] });

    const cancelled = normalize(ITEM_CANCELLED);
    expect(cancelled.row.notice_kind).toBe("취소공고");
    expect(reqs(cancelled).find((r) => r.id === "region")?.rule).toEqual({ type: "region", allowed: ["전남광주"] });
    expect(bidFromRow(asRow(cancelled.row)).cancelled).toBe(true);
  });

  it("round-trips through the DB mapper and the engine never says 참여가능 before extraction", () => {
    const bid = bidFromRow(asRow(normalize(ITEM_NEGOTIATION).row));
    expect(bid.requirements.map((r) => r.id)).toEqual(["license", "region"]);
    expect(bid.attachments).toHaveLength(2);
    const profile = getDemoData(NOW).profile;
    const m = matchBid(bid, { ...profile, region: "경기" }, NOW);
    expect(m.checks.find((c) => c.requirement.id === "license")?.status).toBe("pass");
    expect(m.checks.find((c) => c.requirement.id === "region")?.status).toBe("pass");
    expect(m.verdict).toBe("check");
  });

  it("returns null without a 공고번호 or 공고명", () => {
    expect(normalizeBid({ bidNtceNm: "x" }, { licenseCovered: false, regionCovered: false }, NOW)).toBeNull();
    expect(normalizeBid({ bidNtceNo: "R1" }, { licenseCovered: false, regionCovered: false }, NOW)).toBeNull();
  });

  it("pads numeric 차수 so list and lookup keys agree", () => {
    expect(noticeKey({ bidNtceNo: "R26BK1", bidNtceOrd: "1" })).toBe("R26BK1-001");
    expect(noticeKey({ bidNtceNo: "R26BK1" })).toBe("R26BK1-000");
  });
});

describe("keywords", () => {
  it("derives the profile vocabulary from titles", () => {
    expect(deriveKeywords("누리집 웹접근성 개선 및 유지보수")).toEqual(["유지보수", "홈페이지", "웹", "웹접근성"]);
    expect(deriveKeywords("AI 기반 민원 상담 플랫폼 구축")).toEqual(["민원", "플랫폼", "구축", "인공지능"]);
  });
});

function asRow(w: ReturnType<typeof normalize>["row"]): BidRow {
  return { ...w, collected_at: NOW.toISOString() };
}
