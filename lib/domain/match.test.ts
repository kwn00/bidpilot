import { describe, expect, it } from "vitest";
import { getDemoData } from "../demo";
import {
  DECLARATIONS,
  REGIONS,
  declarationApplies,
  effectiveRequirements,
  matchAll,
  matchBid,
  matchEvery,
  provinceOf,
  regionOf,
  sortMatches,
} from "./match";
import type { Bid, Profile, Requirement } from "./types";

// A fixed Tuesday morning in Korea (2026-12-01 10:00 KST).
const NOW = new Date("2026-12-01T01:00:00Z");
/** formatWon keeps 억 and 만원 together with a no-break space. */
const NB = "\u00a0";
const demo = getDemoData(NOW);
const profile = demo.profile;
const bid = (id: string): Bid => {
  const b = demo.bids.find((x) => x.id === id);
  if (!b) throw new Error(`demo bid ${id} missing`);
  return b;
};
const check = (m: ReturnType<typeof matchBid>, id: string) => {
  const c = m.checks.find((x) => x.requirement.id === id);
  if (!c) throw new Error(`check ${id} missing`);
  return c;
};

const req = (id: string, rule: Requirement["rule"], quote = "공고문 원문"): Requirement => ({
  id,
  title: id,
  rule,
  source: { kind: "attachment", label: "입찰공고문", quote },
});

/** A minimal live-looking notice; override what a test needs. */
function liveBid(over: Partial<Bid> = {}): Bid {
  return {
    id: "R26BK00000001-000",
    source: "live",
    no: "R26BK00000001",
    ord: "000",
    title: "테스트 정보시스템 유지관리",
    agency: "테스트기관",
    localGov: false,
    workType: "일반용역",
    method: "other",
    estPrice: null,
    postedAt: "2026-11-30T00:30:00Z",
    closeAt: "2026-12-08T01:00:00Z",
    openAt: "2026-12-08T02:00:00Z",
    attachments: [],
    keywords: [],
    summary: "",
    scope: [],
    requirements: [],
    requirementsStatus: "extracted",
    competition: {},
    ...over,
  };
}

describe("demo verdicts (prototype behaviour)", () => {
  it("matches every demo notice to the same verdict as the prototype", () => {
    const verdicts = Object.fromEntries(matchEvery(demo.bids, profile, NOW).map((m) => [m.bid.id, m.verdict]));
    expect(verdicts).toEqual({
      b01: "go", b02: "go", b03: "go", b05: "go", b12: "go",
      b04: "check", b06: "check", b07: "check", b08: "check",
      b09: "no", b10: "no", b11: "no", b13: "no", b14: "no", b15: "no", b16: "no", b17: "no", b18: "no",
    });
  });

  it("b01 is 참여가능 with every requirement met", () => {
    const m = matchBid(bid("b01"), profile, NOW);
    expect(m.verdict).toBe("go");
    expect(m.checks.every((c) => c.status === "pass")).toBe(true);
    // The largest qualifying record is quoted.
    expect(check(m, "record").note).toBe(`'솔빛교육청 학사행정시스템 기능개선'(2억${NB}6,000만원) 실적이 기준(1억원) 이상`);
    expect(check(m, "license").note).toBe("소프트웨어사업자(컴퓨터관련서비스사업) [1468] 등록 업종으로 충족");
  });

  it("b04 needs a check because the largest similar record is below the amount", () => {
    const m = matchBid(bid("b04"), profile, NOW);
    expect(m.verdict).toBe("check");
    const c = check(m, "record");
    expect(c.status).toBe("unknown");
    // Values sit in parentheses so the particle after them stays correct.
    expect(c.note).toBe(`유사 실적(최대 2억${NB}6,000만원)이 기준(3억원)에 못 미침. 합산 인정 여부를 공고문에서 확인`);
  });

  it("b10 fails on region and b16 on license", () => {
    expect(check(matchBid(bid("b10"), profile, NOW), "region").note).toBe("본사 소재지(서울)가 참가 가능 지역(부산)에 없음");
    const m16 = matchBid(bid("b16"), profile, NOW);
    expect(m16.verdict).toBe("no");
    expect(check(m16, "license").note).toBe("요구 업종(정보통신공사업 [0036])을 등록하지 않음");
  });

  it("company size: 중기업 cannot enter a 소기업·소상공인 notice", () => {
    const m = matchBid(bid("b02"), { ...profile, size: "medium" }, NOW);
    expect(m.verdict).toBe("no");
    expect(check(m, "size").note).toBe("소기업·소상공인 제한경쟁 대상이 아님(현재 중기업)");
  });
});

describe("direct production (직접생산확인)", () => {
  const withDp = (validUntil: string): Profile => ({
    ...profile,
    directProduction: [{ product: "정보시스템유지관리서비스", validUntil }],
  });

  it("expiring after today but before the deadline → 확인필요", () => {
    // b01 closes 6 business days after Tuesday 2026-12-01: Wednesday 2026-12-09 (KST).
    const m = matchBid(bid("b01"), withDp("2026-12-05"), NOW);
    expect(m.verdict).toBe("check");
    expect(check(m, "dp").note).toBe("입찰 마감(2026.12.09) 전에 유효기간 만료(2026.12.05). 갱신 여부 확인");
  });

  it("already expired → 참여불가", () => {
    const m = matchBid(bid("b01"), withDp("2026-11-30"), NOW);
    expect(m.verdict).toBe("no");
    expect(check(m, "dp").note).toBe("직접생산확인 유효기간 만료(2026.11.30)");
  });

  it("missing validity date → 확인필요", () => {
    const m = matchBid(bid("b01"), withDp(""), NOW);
    expect(check(m, "dp").status).toBe("unknown");
  });

  it("reads 품명 joined by 또는, with 세부품명번호 or written short, as the same certificate", () => {
    // E2E 2026-12: a company holding the certificate was marked 참여불가 for each of these.
    const sw: Profile = { ...profile, directProduction: [{ product: "소프트웨어유지및지원서비스", validUntil: "2027-06-30" }] };
    const maint: Profile = { ...profile, directProduction: [{ product: "정보시스템유지관리서비스", validUntil: "2027-06-30" }] };
    const dp = (product: string) => liveBid({ requirements: [req("dp", { type: "directProduction", product })] });
    expect(check(matchBid(dp("정보시스템유지관리서비스또는소프트웨어유지및지원서비스"), sw, NOW), "dp").status).toBe("pass");
    expect(check(matchBid(dp("정보시스템유지관리서비스(8111189901)"), maint, NOW), "dp").status).toBe("pass");
    expect(check(matchBid(dp("정보시스템유지관리"), maint, NOW), "dp").status).toBe("pass");
    expect(check(matchBid(dp("정보시스템개발서비스또는패키지소프트웨어개발및도입서비스"), maint, NOW), "dp").status).toBe("fail");
  });

  it("uses the Korean calendar day, not the server's UTC day", () => {
    // 2026-11-30 15:30 UTC is already 2026-12-01 00:30 in Seoul.
    const lateUtc = new Date("2026-11-30T15:30:00Z");
    const m = matchBid(bid("b01"), withDp("2026-11-30"), lateUtc);
    expect(check(m, "dp").status).toBe("fail");
  });
});

describe("region", () => {
  const regionBid = (allowed: string[] | "nationwide") =>
    liveBid({ requirements: [req("region", { type: "region", allowed })] });

  it("includes the integrated 전남광주 region", () => {
    expect(REGIONS).toContain("전남광주");
    expect(regionOf("전남광주통합특별시")).toBe("전남광주");
  });

  it("normalises official 시·도 names but keeps 시·군 names city-level", () => {
    expect(regionOf("서울특별시")).toBe("서울");
    expect(regionOf("강원특별자치도")).toBe("강원");
    expect(regionOf(" 경기도 ")).toBe("경기");
    expect(regionOf("광주시")).toBeNull(); // 경기도 광주시
    expect(regionOf("광주광역시")).toBeNull(); // narrower than 전남광주
    expect(regionOf("수원시")).toBeNull();
  });

  it("passes on a full 시·도 name", () => {
    const m = matchBid(regionBid(["서울특별시"]), profile, NOW);
    expect(check(m, "region").status).toBe("pass");
  });

  it("a bare 시·군 is placed by the 시·도 that has it", () => {
    // 수원시 is in 경기 only: a 서울 company is outside it.
    const m = matchBid(regionBid(["수원시"]), profile, NOW);
    expect(check(m, "region").status).toBe("fail");
    // A 경기 company needs its 시·군·구 to tell.
    const gg = check(matchBid(regionBid(["수원시"]), { ...profile, region: "경기" }, NOW), "region");
    expect(gg.status).toBe("unknown");
    expect(gg.note).toBe("본사 시·도(경기)의 일부 지역만 참가 가능(수원시). 프로필에 본사 시·군·구를 입력하면 판정");
    // A name the official list does not have stays 확인필요.
    const odd = check(matchBid(regionBid(["가람시"]), profile, NOW), "region");
    expect(odd.status).toBe("unknown");
    expect(odd.note).toBe("시·군 단위 지역 제한(가람시). 본점 소재 시·군을 확인");
  });

  it("a mix of 시·도 and 시·군 stays 확인필요 when the 시·도 does not match", () => {
    const m = matchBid(regionBid(["부산", "춘천시"]), { ...profile, region: "강원" }, NOW);
    expect(check(m, "region").status).toBe("unknown");
  });

  it("finds the 시·도 a finer value lies in from its first word", () => {
    expect(provinceOf("서울")).toBe("서울");
    expect(provinceOf("서울특별시")).toBe("서울");
    expect(provinceOf("충청북도 청주시")).toBe("충북");
    expect(provinceOf("  경기도   수원시 ")).toBe("경기");
    expect(provinceOf("경기도 광주시")).toBe("경기");
    expect(provinceOf("전북특별자치도 전주시 완산구")).toBe("전북");
    expect(provinceOf("전남광주통합특별시 북구")).toBe("전남광주");
    // The former halves of 전남광주, alone or as the first word.
    expect(provinceOf("광주광역시")).toBe("전남광주");
    expect(provinceOf("전라남도")).toBe("전남광주");
    expect(provinceOf("광주")).toBe("전남광주");
    expect(provinceOf("광주광역시 북구")).toBe("전남광주");
    expect(provinceOf("전라남도 순천시")).toBe("전남광주");
    // A bare 시·군 name or an unknown word names no 시·도.
    expect(provinceOf("수원시")).toBeNull();
    expect(provinceOf("광주시")).toBeNull(); // 경기도 광주시
    expect(provinceOf("광주시 오포읍")).toBeNull();
    expect(provinceOf("청주시 상당구")).toBeNull();
    expect(provinceOf("")).toBeNull();
  });

  it("a 시·군 in another 시·도 → 참여불가", () => {
    const m = matchBid(regionBid(["충청북도 청주시"]), profile, NOW);
    expect(m.verdict).toBe("no");
    const c = check(m, "region");
    expect(c.status).toBe("fail");
    expect(c.note).toBe("본사 소재지(서울)가 참가 가능 지역(충청북도 청주시)에 없음");
  });

  it("a 시·군 in the company's own 시·도 → 확인필요, naming those 시·군", () => {
    const m = matchBid(regionBid(["충청북도 청주시", "경상남도 진주시"]), { ...profile, region: "충북" }, NOW);
    expect(m.verdict).toBe("check");
    expect(check(m, "region").note).toBe(
      "본사 시·도(충북)의 일부 지역만 참가 가능(충청북도 청주시). 프로필에 본사 시·군·구를 입력하면 판정",
    );
  });

  it("mixed 시·도 and 시·군 lists", () => {
    const mixed = regionBid(["부산광역시", "충청북도 청주시", "충청북도 충주시"]);
    // The 시·도 itself is allowed.
    expect(check(matchBid(mixed, { ...profile, region: "부산" }, NOW), "region").status).toBe("pass");
    // Only some 시·군 of the company's 시·도.
    expect(check(matchBid(mixed, { ...profile, region: "충북" }, NOW), "region").note).toBe(
      "본사 시·도(충북)의 일부 지역만 참가 가능(충청북도 청주시, 충청북도 충주시). 프로필에 본사 시·군·구를 입력하면 판정",
    );
    // Neither.
    expect(check(matchBid(mixed, profile, NOW), "region").note).toBe(
      "본사 소재지(서울)가 참가 가능 지역(부산, 충청북도 청주시, 충청북도 충주시)에 없음",
    );
    // A 시·군 in the company's 시·도 wins over a 시·군 whose 시·도 is unknown.
    const withBare = regionBid(["춘천시", "충청북도 청주시"]);
    expect(check(matchBid(withBare, { ...profile, region: "충북" }, NOW), "region").note).toBe(
      "본사 시·도(충북)의 일부 지역만 참가 가능(충청북도 청주시). 프로필에 본사 시·군·구를 입력하면 판정",
    );
    // A bare 시·군 found in only one other 시·도 (춘천시 → 강원) cannot admit a 서울 company.
    expect(check(matchBid(withBare, profile, NOW), "region").note).toBe(
      "본사 소재지(서울)가 참가 가능 지역(춘천시, 충청북도 청주시)에 없음",
    );
  });

  it("전남광주통합특별시 시·군·구 → 확인필요 for a 전남광주 company, 참여불가 for others", () => {
    const sub = regionBid(["전남광주통합특별시 북구", "전남광주통합특별시 광산구"]);
    const local = check(matchBid(sub, { ...profile, region: "전남광주" }, NOW), "region");
    expect(local.status).toBe("unknown");
    expect(local.note).toBe(
      "본사 시·도(전남광주)의 일부 지역만 참가 가능(전남광주통합특별시 북구, 전남광주통합특별시 광산구). 프로필에 본사 시·군·구를 입력하면 판정",
    );
    expect(check(matchBid(sub, profile, NOW), "region").status).toBe("fail");
    // Sub-regions written with the former names lie in 전남광주 too.
    const former = regionBid(["광주광역시 북구", "전라남도 순천시"]);
    expect(check(matchBid(former, { ...profile, region: "전남광주" }, NOW), "region").status).toBe("unknown");
    expect(check(matchBid(former, profile, NOW), "region").status).toBe("fail");
  });

  it("a 광주광역시 or 전라남도 restriction alone is never called 시·군 단위", () => {
    for (const half of ["광주광역시", "전라남도"]) {
      const local = check(matchBid(regionBid([half]), { ...profile, region: "전남광주" }, NOW), "region");
      expect(local.status).toBe("unknown");
      expect(local.note).toBe(`본사 시·도(전남광주)의 일부 지역만 참가 가능(${half}). 프로필에 본사 시·군·구를 입력하면 판정`);
      const other = check(matchBid(regionBid([half]), profile, NOW), "region");
      expect(other.status).toBe("fail");
      expect(other.note).toBe(`본사 소재지(서울)가 참가 가능 지역(${half})에 없음`);
    }
    // The merged 시·도 itself, or both halves joined by the collector, admit the company.
    const jg = { ...profile, region: "전남광주" };
    expect(check(matchBid(regionBid(["전남광주통합특별시"]), jg, NOW), "region").status).toBe("pass");
    expect(check(matchBid(regionBid(["전남광주"]), jg, NOW), "region").status).toBe("pass");
    // Both halves listed apart (as an extracted document may) cover the whole 시·도.
    const both = regionBid(["광주광역시", "전라남도"]);
    expect(check(matchBid(both, jg, NOW), "region").note).toBe("본사 소재지(전남광주)가 참가 가능 지역에 포함");
    expect(check(matchBid(regionBid(["광주", "전남"]), jg, NOW), "region").status).toBe("pass");
    expect(check(matchBid(both, profile, NOW), "region").status).toBe("fail");
  });

  it("a 시·군 restriction asks for the 본사 소재지 when the profile has none, and 전국 still passes", () => {
    expect(check(matchBid(regionBid(["충청북도 청주시"]), { ...profile, region: "" }, NOW), "region").note).toBe(
      "본사 소재지가 입력되지 않음",
    );
    expect(check(matchBid(regionBid(["충청북도 청주시", "전국"]), profile, NOW), "region").status).toBe("pass");
    expect(check(matchBid(regionBid("nationwide"), { ...profile, region: "충북" }, NOW), "region").status).toBe("pass");
  });

  it("fails when only other 시·도 are allowed, and asks when the profile has none", () => {
    expect(check(matchBid(regionBid(["부산"]), profile, NOW), "region").status).toBe("fail");
    expect(check(matchBid(regionBid(["부산"]), { ...profile, region: "" }, NOW), "region").status).toBe("unknown");
    expect(check(matchBid(regionBid("nationwide"), profile, NOW), "region").note).toBe("지역 제한 없음(전국)");
    expect(check(matchBid(regionBid(["전국"]), { ...profile, region: "" }, NOW), "region").status).toBe("pass");
  });
});

describe("region by 본사 시·군·구", () => {
  const regionBid = (allowed: string[]) => liveBid({ requirements: [req("region", { type: "region", allowed })] });
  const at = (region: string, district: string): Profile => ({ ...profile, region, district });
  const note = (allowed: string[], p: Profile) => check(matchBid(regionBid(allowed), p, NOW), "region");

  it("passes when the 시·군 is the company's, fails when it is another 시·군 of the same 시·도", () => {
    const bucheon = ["경기도 부천시"];
    expect(note(bucheon, at("경기", "부천시")).status).toBe("pass");
    expect(note(bucheon, at("경기", "부천시")).note).toBe("본사 소재지(경기 부천시)가 참가 가능 지역에 포함");
    const other = note(bucheon, at("경기", "수원시"));
    expect(other.status).toBe("fail");
    expect(other.note).toBe("본사 소재지(경기 수원시)가 참가 가능 지역(경기도 부천시)에 없음");
    // Without a 시·군·구 it stays 확인필요.
    expect(note(bucheon, at("경기", "")).status).toBe("unknown");
  });

  it("any one of several 시·군 admits the company", () => {
    const list = ["충청북도 청주시", "충청북도 충주시", "경상남도 진주시"];
    expect(note(list, at("충북", "충주시")).status).toBe("pass");
    expect(note(list, at("충북", "제천시")).status).toBe("fail");
    expect(note(list, at("경남", "진주시")).status).toBe("pass");
    expect(note(list, at("경남", "창원시")).status).toBe("fail");
  });

  it("judges the 자치구 of 전남광주 (옛 광주광역시 구) and its 시·군", () => {
    const gwangju = ["전남광주통합특별시 동구", "전남광주통합특별시 서구", "전남광주통합특별시 남구", "전남광주통합특별시 북구", "전남광주통합특별시 광산구"];
    expect(note(gwangju, at("전남광주", "광산구")).status).toBe("pass");
    expect(note(gwangju, at("전남광주", "순천시")).status).toBe("fail");
    // The former names place their 시·군·구 the same way.
    expect(note(["광주광역시 북구"], at("전남광주", "북구")).status).toBe("pass");
    expect(note(["전라남도 순천시"], at("전남광주", "목포시")).status).toBe("fail");
  });

  it("splits 전남광주 into its former halves by the 시·군·구", () => {
    expect(note(["광주광역시"], at("전남광주", "북구")).status).toBe("pass");
    expect(note(["광주광역시"], at("전남광주", "나주시")).status).toBe("fail");
    expect(note(["전라남도"], at("전남광주", "나주시")).status).toBe("pass");
    expect(note(["전라남도"], at("전남광주", "광산구")).status).toBe("fail");
    expect(note(["전남"], at("전남광주", "여수시")).status).toBe("pass");
  });

  it("a 일반구 restriction stays 확인필요 for a company in that 시", () => {
    const wansan = ["전북특별자치도 전주시 완산구"];
    const c = note(wansan, at("전북", "전주시"));
    expect(c.status).toBe("unknown");
    expect(c.note).toBe("구 단위 지역 제한(전북특별자치도 전주시 완산구). 본점 소재 구를 확인");
    expect(note(wansan, at("전북", "군산시")).status).toBe("fail");
  });

  it("a bare name settles only when it names one 시·군·구 in the whole country", () => {
    expect(note(["부천시"], at("경기", "부천시")).status).toBe("pass");
    expect(note(["부천시"], at("경기", "고양시")).status).toBe("fail");
    // 고성군 is in 강원 and 경남.
    expect(note(["고성군"], at("강원", "고성군")).status).toBe("unknown");
    expect(note(["고성군"], at("강원", "속초시")).status).toBe("fail");
    expect(note(["고성군"], at("서울", "중구")).status).toBe("fail");
    // 광주시 is 경기도 광주시, not the former 광주광역시.
    expect(note(["광주시"], at("경기", "광주시")).status).toBe("pass");
    expect(note(["광주시"], at("전남광주", "북구")).status).toBe("fail");
  });

  it("a name missing from the official list stays 확인필요 inside the company's 시·도", () => {
    // 인천 중구 became 제물포구·영종구 on 2026-07-01.
    expect(note(["인천광역시 중구"], at("인천", "제물포구")).status).toBe("unknown");
    expect(note(["인천광역시 검단구"], at("인천", "검단구")).status).toBe("pass");
    expect(note(["인천광역시 중구"], at("서울", "중구")).status).toBe("fail");
  });

  it("ignores a 시·군·구 that does not belong to the profile's 시·도", () => {
    // A stale value (the 시·도 changed) must not decide anything.
    expect(note(["경기도 부천시"], at("서울", "부천시")).status).toBe("fail");
    expect(note(["서울특별시 중구"], at("서울", "부천시")).status).toBe("unknown");
  });

  it("the 시·도 itself still passes whatever the 시·군·구", () => {
    expect(note(["경기도", "충청북도 청주시"], at("경기", "수원시")).status).toBe("pass");
  });
});

describe("records (수행 실적)", () => {
  const recordBid = (withinYears: number, minAmount = 100_000_000) =>
    liveBid({
      requirements: [
        req("record", { type: "record", keywords: ["유지관리"], minAmount, withinYears }, "정보시스템 유지관리 수행 실적"),
      ],
    });
  const single = (year: number, amount = 150_000_000): Profile => ({
    ...profile,
    records: [{ id: "r", title: "가람시 유지관리", agency: "가람시청", amount, year, keywords: ["유지관리"] }],
  });

  it("a record completed exactly `withinYears` ago is a boundary case → 확인필요", () => {
    const m = matchBid(recordBid(3), single(2023), NOW);
    expect(check(m, "record").note).toBe("'가람시 유지관리'(2023년) 실적이 기간 경계에 있음. 완료 월 확인");
  });

  it("inside the window → pass; outside → not found", () => {
    expect(check(matchBid(recordBid(3), single(2024), NOW), "record").status).toBe("pass");
    expect(check(matchBid(recordBid(3), single(2020), NOW), "record").note).toBe(
      "최근 3년 유사 실적을 찾지 못함. 실적 인정 범위를 공고문에서 확인",
    );
  });

  it("no records at all → 확인필요, never 참여불가", () => {
    const m = matchBid(recordBid(3), { ...profile, records: [] }, NOW);
    expect(check(m, "record").note).toBe("프로필에 수행 실적이 없어 판단할 수 없음");
    expect(m.verdict).toBe("check");
  });

  it("minAmount 0 says 기준 충족", () => {
    expect(check(matchBid(recordBid(3, 0), single(2025), NOW), "record").note).toBe(
      `'가람시 유지관리'(1억${NB}5,000만원) 실적이 기준 충족`,
    );
  });
});

describe("credit", () => {
  const creditBid = (minGrade: string) => liveBid({ requirements: [req("credit", { type: "credit", minGrade })] });
  it("compares grades on the rating scale", () => {
    expect(check(matchBid(creditBid("BBB-"), profile, NOW), "credit").status).toBe("pass");
    expect(check(matchBid(creditBid("A0"), profile, NOW), "credit").status).toBe("fail");
  });
  it("an unreadable grade on either side stays 확인필요", () => {
    expect(check(matchBid(creditBid("BBB-"), { ...profile, creditGrade: "" }, NOW), "credit").status).toBe("unknown");
    expect(check(matchBid(creditBid("B++"), profile, NOW), "credit").status).toBe("unknown");
  });
});

describe("exclude keywords", () => {
  it("flags b12 (하드웨어) and keeps it out of the feed only", () => {
    const m = matchBid(bid("b12"), profile, NOW);
    expect(m.excludedBy).toBe("하드웨어");
    expect(matchEvery(demo.bids, profile, NOW).some((x) => x.bid.id === "b12")).toBe(true);
    expect(matchAll(demo.bids, profile, NOW).some((x) => x.bid.id === "b12")).toBe(false);
  });
  it("ignores blank exclude entries", () => {
    expect(matchBid(bid("b01"), { ...profile, excludes: ["  ", ""] }, NOW).excludedBy).toBeUndefined();
  });
});

describe("live data: attachments not read yet", () => {
  const passing = [req("license", { type: "license", anyOf: ["1468"] }), req("region", { type: "region", allowed: "nationwide" })];

  it.each(["pending", "api_only"] as const)("%s adds an unknown attachment item, so never 참여가능", (status) => {
    const b = liveBid({ requirements: passing, requirementsStatus: status });
    const m = matchBid(b, profile, NOW);
    expect(m.verdict).toBe("check");
    const last = m.checks[m.checks.length - 1];
    expect(last.status).toBe("unknown");
    expect(last.note).toBe("첨부 문서의 참가자격 확인 필요");
    expect(last.requirement.source).toEqual({ kind: "attachment", label: "첨부 문서", quote: "첨부 문서 분석 전입니다." });
  });

  it.each(["failed", "unsupported"] as const)("%s says the attachments could not be read", (status) => {
    const m = matchBid(liveBid({ requirements: passing, requirementsStatus: status }), profile, NOW);
    expect(m.verdict).toBe("check");
    expect(m.checks[m.checks.length - 1].note).toBe("첨부 문서를 자동으로 읽지 못함");
  });

  it("a failing API requirement still wins over the pending attachment", () => {
    const b = liveBid({
      requirements: [req("license", { type: "license", anyOf: ["0036"] }, "정보통신공사업 [0036]")],
      requirementsStatus: "pending",
    });
    expect(matchBid(b, profile, NOW).verdict).toBe("no");
  });

  it("extracted notices are judged on their own requirements", () => {
    const b = liveBid({ requirements: passing, requirementsStatus: "extracted" });
    expect(effectiveRequirements(b)).toHaveLength(2);
    expect(matchBid(b, profile, NOW).verdict).toBe("go");
  });

  it("an extracted notice with no requirements at all is not 참여가능", () => {
    const m = matchBid(liveBid({ requirements: [], requirementsStatus: "extracted" }), profile, NOW);
    expect(m.verdict).toBe("check");
    expect(m.checks).toHaveLength(1);
  });
});

describe("공통 조항 (general clauses)", () => {
  const passing = [req("license", { type: "license", anyOf: ["1468"] }), req("region", { type: "region", allowed: "nationwide" })];
  const general = (clause: "registration" | "disqualification" | "conglomerate" | "jointBanned" | "swBusiness") =>
    req(`g-${clause}`, { type: "general", clause });
  const all = [general("registration"), general("disqualification"), general("conglomerate"), general("jointBanned"), general("swBusiness")];

  const confirmed: Profile = { ...profile, declarations: ["registration", "disqualification", "conglomerate"] };

  it("the demo company is judged as if it confirmed every declaration, so visitors see 참여가능 notices", () => {
    // Visitors and accounts without a saved profile are judged as the demo
    // company. The company form starts these unticked (CompanyForm formStart).
    expect(profile.declarations).toEqual(["registration", "disqualification", "conglomerate"]);
    expect(profile.size).not.toBe("large");
    for (const d of DECLARATIONS) expect(declarationApplies(profile, d)).toBe(true);
    expect(matchBid(liveBid({ requirements: [...passing, ...all] }), profile, NOW).verdict).toBe("go");
    const unconfirmed: Profile = { ...profile, declarations: [] };
    expect(matchBid(liveBid({ requirements: [...passing, ...all] }), unconfirmed, NOW).verdict).toBe("check");
  });

  it("a company that confirmed every declaration gets 참여가능 on a notice of only 공통 조항", () => {
    const m = matchBid(liveBid({ requirements: [...passing, ...all] }), confirmed, NOW);
    expect(m.verdict).toBe("go");
    expect(check(m, "g-registration").note).toBe("회사 프로필에서 확인함(입찰참가자격 등록)");
    expect(check(m, "g-jointBanned").note).toBe("공동수급 불가: 단독으로 참여하면 해당 없음");
    expect(check(m, "g-swBusiness").note).toBe("등록 업종(소프트웨어사업자(컴퓨터관련서비스사업) [1468])으로 소프트웨어사업자 신고 확인");
  });

  it("a 중견·대기업 profile never settles the 대기업 limit from the declaration", () => {
    const large: Profile = { ...confirmed, size: "large" };
    const c = check(matchBid(liveBid({ requirements: [general("conglomerate")] }), large, NOW), "g-conglomerate");
    expect(c.status).toBe("unknown");
    expect(c.note).toBe("기업 규모(중견·대기업)로는 대기업 참여 제한 해당 여부를 판단할 수 없음. 공고문의 제한 대상 확인");
    expect(check(matchBid(liveBid({ requirements: [general("conglomerate")] }), { ...confirmed, size: "medium" }, NOW), "g-conglomerate").status).toBe("pass");
  });

  it("an unconfirmed declaration stays 확인필요 and says where to confirm it", () => {
    const p: Profile = { ...profile, declarations: ["registration", "conglomerate"] };
    const m = matchBid(liveBid({ requirements: [...passing, ...all] }), p, NOW);
    expect(m.verdict).toBe("check");
    const c = check(m, "g-disqualification");
    expect(c.status).toBe("unknown");
    expect(c.note).toBe("공통 참가자격 확인 필요(입찰 참가 제한 사유 없음). 회사 프로필에서 한 번 체크하면 모든 공고에 적용");
    expect(check(m, "g-registration").status).toBe("pass");
  });

  it("a profile stored before declarations existed confirms nothing", () => {
    const p = { ...profile, declarations: undefined } as unknown as Profile;
    expect(check(matchBid(liveBid({ requirements: [general("registration")] }), p, NOW), "g-registration").status).toBe("unknown");
  });

  it("공동수급 불가 never needs a check; 소프트웨어사업자 신고 follows the registered 업종", () => {
    const none: Profile = { ...profile, declarations: [], licenses: [] };
    const m = matchBid(liveBid({ requirements: [general("jointBanned"), general("swBusiness")] }), none, NOW);
    expect(check(m, "g-jointBanned").status).toBe("pass");
    expect(check(m, "g-swBusiness").status).toBe("unknown");
    const byName: Profile = { ...none, licenses: [{ code: "9999", name: "소프트웨어사업자(패키지소프트웨어개발·공급사업)" }] };
    expect(check(matchBid(liveBid({ requirements: [general("swBusiness")] }), byName, NOW), "g-swBusiness").status).toBe("pass");
  });
});

describe("업종 조건 확인 (licenseCheck)", () => {
  const reason = "업종 제한이 여러 개(1468, 0036). 모두 필요한지 하나만 필요한지 공고문에서 확인";
  const combo = req("license-combo", { type: "licenseCheck", codes: ["1468", "0036"], reason });

  it("holding every listed 업종 settles it", () => {
    const p: Profile = { ...profile, licenses: [...profile.licenses, { code: "0036", name: "정보통신공사업" }] };
    const c = check(matchBid(liveBid({ requirements: [combo] }), p, NOW), "license-combo");
    expect(c.status).toBe("pass");
    expect(c.note).toBe("나열된 업종(1468, 0036)을 모두 등록함");
  });

  it("holding only some stays 확인필요 and names the missing ones", () => {
    const c = check(matchBid(liveBid({ requirements: [combo] }), profile, NOW), "license-combo");
    expect(c.status).toBe("unknown");
    expect(c.note).toBe(`미등록 업종(0036). ${reason}`);
  });
});

describe("method other and unknown 추정가격", () => {
  it("match runs and the missing price neither adds nor subtracts fit", () => {
    const base = liveBid({ keywords: ["유지관리"], requirements: [], requirementsStatus: "pending" });
    const unknownPrice = matchBid(base, profile, NOW);
    expect(unknownPrice.fit).toBe(30 + 12);
    expect(unknownPrice.fitReasons).toEqual(["관심 키워드 유지관리"]);
    expect(matchBid({ ...base, estPrice: 100_000_000 }, profile, NOW).fit).toBe(30 + 12 + 12);
    expect(matchBid({ ...base, estPrice: 5_000_000_000 }, profile, NOW).fit).toBe(30 + 12 - 10);
  });
});

describe("sortMatches", () => {
  it("orders by verdict, then the nearest deadline, then fit", () => {
    const sorted = sortMatches(matchEvery(demo.bids, profile, NOW));
    const rank = { go: 0, check: 1, no: 2 } as const;
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1];
      const b = sorted[i];
      expect(rank[a.verdict]).toBeLessThanOrEqual(rank[b.verdict]);
      if (a.verdict === b.verdict) expect(Date.parse(a.bid.closeAt)).toBeLessThanOrEqual(Date.parse(b.bid.closeAt));
    }
  });
});

describe("준비할 서류와 평가 항목", () => {
  const sw = req("license", { type: "license", anyOf: ["1468"] });
  const pledge: Requirement = {
    ...req("m-pledge", { type: "manual", reason: "서약서 제출 여부 확인" }, "청렴계약이행서약서를 제출하여야 입찰에 참가할 수 있음"),
    title: "청렴계약이행서약서 제출",
  };
  const aside: Requirement = {
    ...req("m-aside", { type: "manual", reason: "평가 항목의 실적은 배점 기준이므로 참가자격이 아님." }, "최근 3년 유사사업 실적"),
    title: "수행 실적",
  };
  const doc: Requirement = {
    ...req("m-doc", { type: "manual", reason: "확약서 발급 가능 여부 확인" }, "제조사의 기술지원확약서를 계약체결 시 제출"),
    title: "제조사 기술지원확약서",
  };

  it("leaves pledges and evaluation items out of the verdict", () => {
    const m = matchBid(liveBid({ requirements: [sw, pledge, aside] }), profile, NOW);
    expect(m.verdict).toBe("go");
    expect(m.checks.map((c) => c.requirement.id)).toEqual(["license"]);
    expect(m.paperwork.map((r) => r.id)).toEqual(["m-pledge"]);
    expect(m.asides.map((r) => r.id)).toEqual(["m-aside"]);
  });

  it("keeps a document to obtain as 확인필요, marked as a document", () => {
    const m = matchBid(liveBid({ requirements: [sw, doc] }), profile, NOW);
    expect(m.verdict).toBe("check");
    expect(check(m, "m-doc")).toMatchObject({ status: "unknown", document: true });
    expect(check(m, "license").document).toBeUndefined();
  });

  it("stays 확인필요 when nothing but pledges is left to check", () => {
    const m = matchBid(liveBid({ requirements: [pledge] }), profile, NOW);
    expect(m.verdict).toBe("check");
    expect(m.checks.map((c) => c.requirement.id)).toEqual(["requirements-missing"]);
    expect(m.paperwork).toHaveLength(1);
  });
});

