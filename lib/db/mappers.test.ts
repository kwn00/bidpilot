import { describe, expect, it } from "vitest";
import { getDemoData } from "../demo";
import { bidFromRow, bidToRow, parseAttachmentReads, parseAttachments, parseCompetition, parseRequirements, prespecFromRow, profileFromJson } from "./mappers";
import type { BidRow, PrespecRow } from "./types";

const NOW = new Date("2026-12-01T01:00:00Z");
const demo = getDemoData(NOW);

function row(over: Partial<BidRow> = {}): BidRow {
  return {
    id: "R26BK01234567-000",
    bid_no: "R26BK01234567",
    bid_ord: "000",
    title: "정보시스템 유지관리 용역",
    agency: "조달청",
    demand_agency: "테스트시",
    work_type: "일반용역",
    is_sw: true,
    contract_method: "제한경쟁",
    award_method: "협상에의한계약",
    method: "negotiation",
    est_price: 200000000,
    budget: 220000000,
    base_price: null,
    lower_rate: "89.995",
    tech_ratio: 90,
    price_ratio: 10,
    local_gov: false,
    posted_at: "2026-11-30T00:30:00+00:00",
    question_at: null,
    close_at: "2026-12-08T01:00:00+00:00",
    open_at: "2026-12-08T02:00:00+00:00",
    notice_kind: "등록공고",
    changed_at: null,
    change_reason: null,
    urgent: false,
    notice_url: "https://www.g2b.go.kr/",
    attachments: [{ name: "공고문.hwpx", url: "https://example.org/a.hwpx" }],
    keywords: ["유지관리"],
    summary: null,
    scope: [],
    requirements: [],
    requirements_status: "api_only",
    extraction_meta: null,
    competition: null,
    raw: {},
    collected_at: "2026-11-30T01:00:00+00:00",
    updated_at: "2026-11-30T01:00:00+00:00",
    ...over,
  };
}

describe("bidFromRow", () => {
  it("maps a live row to a domain bid", () => {
    const b = bidFromRow(row());
    expect(b.source).toBe("live");
    expect(b.no).toBe("R26BK01234567");
    expect(b.demandAgency).toBe("테스트시");
    expect(b.lowerRate).toBe(89.995);
    expect(b.ratio).toEqual({ tech: 90, price: 10 });
    expect(b.estPrice).toBe(200_000_000);
    expect(b.basePrice).toBeUndefined();
    expect(b.summary).toBe("");
    expect(b.competition).toEqual({});
    expect(b.requirementsStatus).toBe("api_only");
    expect(b.amended).toBeUndefined();
    expect(b.cancelled).toBeUndefined();
  });

  it("reads the collector's SW reasons from raw, and leaves them out when there are none", () => {
    expect(bidFromRow(row({ raw: { swReasons: ["업종 1468", " 공고명 '정보시스템' ", 3, ""] } })).swReasons).toEqual([
      "업종 1468",
      "공고명 '정보시스템'",
    ]);
    for (const raw of [{}, { swReasons: [] }, { swReasons: null }, [], null]) expect("swReasons" in bidFromRow(row({ raw }))).toBe(false);
  });

  it("treats a zero or missing 추정가격 as unknown and falls back on dates", () => {
    const b = bidFromRow(row({ est_price: 0, open_at: null, posted_at: null, method: "bogus" as never }));
    expect(b.estPrice).toBeNull();
    expect(b.openAt).toBe(b.closeAt);
    expect(b.postedAt).toBe("2026-11-30T01:00:00+00:00");
    expect(b.method).toBe("other");
  });

  it("marks amended and cancelled notices", () => {
    expect(bidFromRow(row({ notice_kind: "변경공고", changed_at: "2026-12-01T05:00:00Z", change_reason: "일정 변경" })).amended).toEqual({
      reason: "일정 변경",
      at: "2026-12-01T05:00:00Z",
    });
    expect(bidFromRow(row({ notice_kind: "취소공고" })).cancelled).toBe(true);
  });

  it("round-trips the demo notices through a row", () => {
    for (const bid of demo.bids) {
      const back = bidFromRow({ ...row(), ...bidToRow(bid) } as BidRow);
      const { prespecId: _prespecId, source: _source, ...expected } = bid;
      const { source, ...actual } = back;
      expect(source).toBe("live");
      expect(actual).toMatchObject(JSON.parse(JSON.stringify(expected)));
    }
  });
});

describe("parseRequirements", () => {
  const good = {
    id: "license",
    title: "업종(면허) 제한",
    rule: { type: "license", anyOf: ["1468"] },
    source: { kind: "api", label: "면허제한정보", quote: "소프트웨어사업자 [1468]" },
  };

  it("keeps well-formed items", () => {
    expect(parseRequirements([good])).toEqual([good]);
  });

  it("drops malformed items and adds one 확인필요 item in their place", () => {
    const out = parseRequirements([
      good,
      { ...good, id: "x", rule: { type: "license", anyOf: [] } },
      { ...good, id: "y", rule: { type: "teleport" } },
      "nonsense",
      null,
    ]);
    expect(out).toHaveLength(2);
    expect(out[1].id).toBe("requirements-invalid");
    expect(out[1].rule.type).toBe("manual");
  });

  it("reads general and licenseCheck rules, rejecting unknown clauses", () => {
    const general = { ...good, id: "g", rule: { type: "general", clause: "disqualification" } };
    const combo = { ...good, id: "license-combo", rule: { type: "licenseCheck", codes: ["1468", "0036"], reason: "공고문에서 확인" } };
    const badClause = { ...good, id: "g2", rule: { type: "general", clause: "anything" } };
    const out = parseRequirements([general, combo, badClause]);
    expect(out.slice(0, 2)).toEqual([general, combo]);
    expect(out[2].id).toBe("requirements-invalid");
  });

  it("upgrades the collector's legacy 복수 업종 제한 manual item to licenseCheck", () => {
    const reason = "업종 제한이 여러 개(0036, 1468). 모두 필요한지 하나만 필요한지 공고문에서 확인";
    const legacy = { ...good, id: "license-combo", title: "복수 업종 제한", rule: { type: "manual", reason } };
    expect(parseRequirements([legacy])[0].rule).toEqual({ type: "licenseCheck", codes: ["0036", "1468"], reason });
    // Anything it cannot read stays the manual item it was.
    const odd = { ...legacy, rule: { type: "manual", reason: "업종 제한이 여러 개(정보통신공사업)" } };
    expect(parseRequirements([odd])[0].rule.type).toBe("manual");
    const other = { ...legacy, id: "x-manual" };
    expect(parseRequirements([other])[0].rule.type).toBe("manual");
  });

  it("renames duplicate ids and ignores non-arrays", () => {
    expect(parseRequirements([good, good]).map((r) => r.id)).toEqual(["license", "license-2"]);
    expect(parseRequirements({ not: "an array" })).toEqual([]);
    expect(parseRequirements(null)).toEqual([]);
  });

  it("validates each rule type", () => {
    const record = { ...good, id: "record", rule: { type: "record", keywords: ["유지관리"], minAmount: 100000000, withinYears: 3 } };
    const badRecord = { ...good, id: "record2", rule: { type: "record", keywords: ["유지관리"], minAmount: -1, withinYears: 3 } };
    const region = { ...good, id: "region", rule: { type: "region", allowed: "nationwide" } };
    const size = { ...good, id: "size", rule: { type: "companySize", allowed: ["small", "giant"] } };
    const out = parseRequirements([record, badRecord, region, size]);
    expect(out.map((r) => r.id)).toEqual(["record", "region", "requirements-invalid"]);
  });
});

describe("parseRequirements: 소프트웨어사업자 신고 without a code", () => {
  it("reads a stored manual item naming 컴퓨터관련서비스사업 as 업종 1468", () => {
    const stored = [
      {
        id: "x-manual",
        title: "소프트웨어사업자 등록",
        rule: { type: "manual", reason: "4자리 업종코드가 문서에 없어 확인이 필요함" },
        source: { kind: "attachment", label: "입찰공고문", quote: "「소프트웨어 진흥법」에 따른 소프트웨어사업자(컴퓨터관련서비스사업)로 등록한 업체" },
      },
      {
        id: "x-manual-2",
        title: "관리확인서",
        rule: { type: "manual", reason: "제출 여부 확인" },
        source: { kind: "attachment", label: "입찰공고문", quote: "소프트웨어사업자 일반 현황 관리확인서 1부" },
      },
    ];
    expect(parseRequirements(stored).map((r) => r.rule)).toEqual([
      { type: "license", anyOf: ["1468"] },
      { type: "manual", reason: "제출 여부 확인" },
    ]);
  });
});

describe("parseAttachments / parseCompetition", () => {
  it("keeps only http(s) links", () => {
    expect(
      parseAttachments([
        { name: "a.pdf", url: "https://x.example/a.pdf" },
        { name: "b.pdf", url: "javascript:alert(1)" },
        { url: "http://x.example/c.hwp" },
        42,
      ]),
    ).toEqual([
      { name: "a.pdf", url: "https://x.example/a.pdf" },
      { name: "첨부 파일", url: "http://x.example/c.hwp" },
    ]);
  });

  it("drops malformed competition fields", () => {
    expect(parseCompetition({ incumbent: { name: "A" }, pastBidders: [3, "4", "x"], techScores: [{ winner: 80 }] })).toEqual({
      pastBidders: [3, 4],
    });
    expect(parseCompetition("nope")).toEqual({});
  });
});

describe("prespecFromRow", () => {
  it("maps linked notices and links", () => {
    const r: PrespecRow = {
      id: "R26BD01234567",
      title: "사전규격",
      agency: "테스트시",
      est_price: null,
      posted_at: "2026-11-30T01:00:00Z",
      opinion_close_at: null,
      is_sw: true,
      linked_bid_ids: ["R26BK01234567-000"],
      spec_urls: [{ name: "규격서.pdf", url: "https://x.example/s.pdf" }],
      keywords: [],
      raw: {},
      collected_at: "2026-11-30T02:00:00Z",
    };
    const p = prespecFromRow(r);
    expect(p.no).toBe(r.id);
    expect(p.estPrice).toBeNull();
    expect(p.opinionCloseAt).toBe(p.postedAt);
    expect(p.linkedBidIds).toEqual(["R26BK01234567-000"]);
    expect(p.specUrls).toHaveLength(1);
  });
});

describe("profileFromJson", () => {
  it("sanitises a stored profile over a fallback", () => {
    const p = profileFromJson(
      {
        companyName: "㈜테스트",
        size: "huge",
        region: "서울특별시",
        licenses: [{ code: "1468" }, { name: "no code" }],
        records: [{ title: "실적", amount: "100000000", year: 2025, keywords: ["유지관리", 3] }, { title: "bad" }],
        interests: ["유지관리", 7],
        amountMax: 0,
      },
      demo.profile,
    );
    expect(p).not.toBeNull();
    expect(p?.companyName).toBe("㈜테스트");
    expect(p?.size).toBe(demo.profile.size);
    expect(p?.region).toBe("서울");
    expect(p?.licenses).toEqual([{ code: "1468", name: "1468" }]);
    expect(p?.records).toEqual([{ id: "r1", title: "실적", agency: "", amount: 100_000_000, year: 2025, keywords: ["유지관리"] }]);
    expect(p?.interests).toEqual(["유지관리"]);
    expect(p?.amountMax).toBe(demo.profile.amountMax);
    // A stored profile without declarations confirms nothing, though the demo fallback confirms all three.
    expect(demo.profile.declarations).toHaveLength(3);
    expect(p?.declarations).toEqual([]);
    expect(profileFromJson({ companyName: "㈜테스트" }, demo.profile)?.declarations).toEqual([]);
    expect(profileFromJson({ companyName: "㈜테스트", declarations: [] }, demo.profile)?.declarations).toEqual([]);
    expect(profileFromJson({ declarations: ["conglomerate", "x", "registration"] }, demo.profile)?.declarations).toEqual([
      "registration",
      "conglomerate",
    ]);
    expect(profileFromJson("x", demo.profile)).toBeNull();
  });

  it("keeps a stored 시·군·구 only when it lies in the stored 시·도", () => {
    expect(profileFromJson({ region: "경기도", district: "부천시" }, demo.profile)?.district).toBe("부천시");
    expect(profileFromJson({ region: "서울", district: "부천시" }, demo.profile)?.district).toBe("");
    // Profiles saved before the field existed have none.
    expect(profileFromJson({ region: "경기" }, demo.profile)?.district).toBe("");
  });
});

describe("parseAttachmentReads (bids.extraction_meta.files)", () => {
  it("turns the job's file outcomes into readings", () => {
    const meta = {
      model: "m",
      files: [
        { name: "공고문.pdf", url: "https://www.g2b.go.kr/f/1", status: "ok", kind: "pdf", chars: 1200 },
        { name: "규격서.pdf", url: "https://www.g2b.go.kr/f/2", status: "unsupported", error: "텍스트를 읽을 수 없음(스캔한 문서일 수 있음)" },
        { name: "첨부.zip", url: "javascript:alert(1)", status: "skipped", error: "압축 파일(.zip)은 읽지 않음" },
        "junk",
      ],
    };
    expect(parseAttachmentReads(meta)).toEqual([
      { name: "공고문.pdf", url: "https://www.g2b.go.kr/f/1", state: "read" },
      { name: "규격서.pdf", url: "https://www.g2b.go.kr/f/2", state: "unread", reason: "스캔한 이미지 문서라 글자를 읽지 못함" },
      { name: "첨부.zip", state: "unread", reason: "압축 파일은 자동으로 읽지 않음" },
    ]);
    expect(bidFromRow(row({ extraction_meta: meta })).attachmentReads).toHaveLength(3);
  });

  it("is undefined until the job has recorded files", () => {
    expect(parseAttachmentReads(null)).toBeUndefined();
    expect(parseAttachmentReads({ error: "x" })).toBeUndefined();
    expect(parseAttachmentReads({ files: [] })).toBeUndefined();
    expect(bidFromRow(row()).attachmentReads).toBeUndefined();
  });
});
