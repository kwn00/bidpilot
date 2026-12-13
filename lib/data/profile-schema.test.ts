import { describe, expect, it } from "vitest";
import { demoProfile } from "../demo";
import type { Profile } from "../domain/types";
import { PROFILE_LIMITS, parseProfileInput } from "./profile-schema";

const NOW = new Date("2026-11-30T01:00:00Z");
const base = (): Profile => structuredClone(demoProfile(NOW));

function errorOf(input: unknown): string {
  const r = parseProfileInput(input);
  if (r.ok) throw new Error("expected a validation error");
  return r.error;
}

describe("parseProfileInput", () => {
  it("accepts the demo profile unchanged", () => {
    const p = base();
    const r = parseProfileInput(p);
    expect(r).toEqual({ ok: true, profile: p });
  });

  it("trims strings, drops unknown keys and de-duplicates lists", () => {
    const p = base();
    const input = {
      ...p,
      companyName: "  우리 회사  ",
      extra: "dropped",
      licenses: [p.licenses[0], { ...p.licenses[0], name: "중복" }],
      interests: ["유지관리", "유지관리", " 웹 "],
      records: [p.records[0], { ...p.records[1], id: p.records[0]!.id }],
    };
    const r = parseProfileInput(input);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.profile.companyName).toBe("우리 회사");
    expect("extra" in r.profile).toBe(false);
    expect(r.profile.licenses).toEqual([p.licenses[0]]);
    expect(r.profile.interests).toEqual(["유지관리", "웹"]);
    expect(new Set(r.profile.records.map((x) => x.id)).size).toBe(2);
  });

  it("normalizes a region alias and accepts an empty region and credit grade", () => {
    const r = parseProfileInput({ ...base(), region: "서울특별시", creditGrade: "" });
    expect(r.ok && r.profile.region).toBe("서울");
    expect(r.ok && r.profile.creditGrade).toBe("");
    expect(parseProfileInput({ ...base(), region: "" }).ok).toBe(true);
  });

  it("keeps a 시·군·구 of the chosen 시·도 and rejects one from another", () => {
    const r = parseProfileInput({ ...base(), region: "경기도", district: " 부천시 " });
    expect(r.ok && r.profile.region).toBe("경기");
    expect(r.ok && r.profile.district).toBe("부천시");
    expect(errorOf({ ...base(), region: "서울", district: "부천시" })).toBe("본점 소재 시·군·구를 확인해 주세요.");
    expect(errorOf({ ...base(), region: "", district: "부천시" })).toBe("본점 소재 시·군·구를 확인해 주세요.");
    // Clients from before the field existed send none.
    const old: Partial<Profile> = base();
    delete old.district;
    const legacy = parseProfileInput(old);
    expect(legacy.ok && legacy.profile.district).toBe("");
  });

  it("fills an empty license name with the code", () => {
    const r = parseProfileInput({ ...base(), licenses: [{ code: "1468", name: "" }] });
    expect(r.ok && r.profile.licenses).toEqual([{ code: "1468", name: "1468" }]);
  });

  it("names the field and the item in Korean", () => {
    const p = base();
    const records = [...p.records, { id: "r9", title: "  ", agency: "", amount: 0, year: 2026, keywords: [] }];
    expect(errorOf({ ...p, records })).toBe(`수행 실적 ${records.length}번째 항목의 사업명을 입력해 주세요.`);
    expect(errorOf({ ...p, companyName: "가".repeat(PROFILE_LIMITS.companyName + 1) })).toBe(
      "회사 이름은 100자까지 입력할 수 있어요.",
    );
    expect(errorOf({ ...p, interests: Array.from({ length: PROFILE_LIMITS.tags + 1 }, (_, i) => `k${i}`) })).toBe(
      "관심 키워드는 50개까지 저장할 수 있어요.",
    );
    expect(errorOf({ ...p, interests: ["가".repeat(PROFILE_LIMITS.keyword + 1)] })).toBe(
      "관심 키워드 1번째 항목은 30자까지 입력할 수 있어요.",
    );
    expect(errorOf({ ...p, directProduction: [{ product: "정보시스템유지관리서비스", validUntil: "2026-13-40" }] })).toBe(
      "직접생산확인 1번째 항목의 유효기간을 확인해 주세요.",
    );
    expect(errorOf({ ...p, region: "평양" })).toBe("본점 소재지를 확인해 주세요.");
    expect(errorOf({ ...p, creditGrade: "S" })).toBe("신용등급을 확인해 주세요.");
    expect(errorOf({ ...p, size: "huge" })).toBe("기업 규모를 확인해 주세요.");
  });

  it("checks amounts and years", () => {
    const p = base();
    expect(errorOf({ ...p, amountMin: 5, amountMax: 4 })).toBe("희망 금액대의 최대 금액은 0보다 크고 최소 금액 이상이어야 해요.");
    expect(errorOf({ ...p, amountMin: 0, amountMax: 0 })).toBe("희망 금액대의 최대 금액은 0보다 크고 최소 금액 이상이어야 해요.");
    expect(errorOf({ ...p, amountMin: -1 })).toBe("희망 금액대를 확인해 주세요.");
    expect(errorOf({ ...p, amountMax: 1.5 })).toBe("희망 금액대를 확인해 주세요.");
    expect(errorOf({ ...p, records: [{ ...p.records[0], year: 3 }] })).toBe("수행 실적 1번째 항목의 연도를 확인해 주세요.");
    expect(errorOf({ ...p, records: [{ ...p.records[0], amount: Number.NaN }] })).toBe(
      "수행 실적 1번째 항목의 계약금액을 확인해 주세요.",
    );
  });

  it("declarations: optional for older clients, de-duplicated in form order, unknown values rejected", () => {
    const { declarations: _omit, ...older } = base();
    const r = parseProfileInput(older);
    expect(r.ok && r.profile.declarations).toEqual([]);
    const mixed = parseProfileInput({ ...base(), declarations: ["conglomerate", "registration", "conglomerate"] });
    expect(mixed.ok && mixed.profile.declarations).toEqual(["registration", "conglomerate"]);
    expect(errorOf({ ...base(), declarations: ["jointBanned"] })).toBe("공통 참가자격 1번째 항목을 확인해 주세요.");
  });

  it("rejects non-objects", () => {
    expect(errorOf(null)).toBe("프로필을 확인해 주세요.");
    expect(errorOf("x")).toBe("프로필을 확인해 주세요.");
    expect(errorOf([])).toBe("프로필을 확인해 주세요.");
  });

  it("keeps the largest valid profile under the database cap (256 KiB)", () => {
    const L = PROFILE_LIMITS;
    const s = (n: number) => "가".repeat(n);
    const big: Profile = {
      companyName: s(L.companyName),
      bizNo: "1".repeat(L.bizNo),
      size: "small",
      region: "서울",
      district: "영등포구",
      licenses: Array.from({ length: L.licenses }, (_, i) => ({ code: `${i}`.padStart(L.licenseCode, "0"), name: s(L.licenseName) })),
      directProduction: Array.from({ length: L.directProduction }, (_, i) => ({
        product: `${s(L.product - 3)}${i}`.padEnd(L.product, "가"),
        validUntil: "2027-01-01",
      })),
      creditGrade: "BBB0",
      records: Array.from({ length: L.records }, (_, i) => ({
        id: `r${i}`.padEnd(L.recordId, "x"),
        title: s(L.recordTitle),
        agency: s(L.recordAgency),
        amount: L.amount,
        year: 2026,
        keywords: Array.from({ length: L.recordKeywords }, (_, k) => `${k}${s(L.keyword - 2)}`),
      })),
      interests: Array.from({ length: L.tags }, (_, i) => `${i}${s(L.keyword - 2)}`),
      excludes: Array.from({ length: L.tags }, (_, i) => `${i}${s(L.keyword - 2)}`),
      amountMin: 0,
      amountMax: L.amount,
      declarations: ["registration", "disqualification", "conglomerate"],
    };
    const r = parseProfileInput(big);
    expect(r.ok).toBe(true);
    // jsonb::text adds a space after each ":" and ","; leave room for it.
    expect(new TextEncoder().encode(JSON.stringify(big)).length * 1.1).toBeLessThan(262_144);
  });
});
