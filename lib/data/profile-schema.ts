// Validation for the saveProfile server action (lib/data/actions.ts). Pure, so
// it is unit-tested, and kept out of the "use server" file, which may only
// export async functions.
//
// The action receives whatever a client sends, not only what the form builds,
// so every field is checked for type and size, strings are trimmed, unknown
// keys are dropped, and lists are de-duplicated. The limits keep the stored
// JSON well under the 256 KiB the database allows (0002_auth_access.sql).
// A failure returns one Korean sentence naming the field, for the toast.

import { z } from "zod";
import type { Profile } from "../domain/types";
import { CREDIT_GRADES, DECLARATIONS, regionOf } from "../domain/match";
import { cleanDistrict } from "../domain/districts";

export const PROFILE_LIMITS = {
  companyName: 100,
  bizNo: 20,
  licenses: 50,
  licenseCode: 20,
  licenseName: 100,
  directProduction: 50,
  product: 100,
  records: 100,
  recordId: 40,
  recordTitle: 150,
  recordAgency: 100,
  recordKeywords: 10,
  keyword: 30,
  tags: 50,
  /** 10조원: far above any 용역 contract, low enough to stay an exact integer. */
  amount: 10_000_000_000_000,
  yearMin: 1950,
  yearMax: 2100,
} as const;

const L = PROFILE_LIMITS;

const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => z.string().trim().min(1).max(max);
const won = z.number().int().min(0).max(L.amount);
const keyword = required(L.keyword);

const isoDate = z.iso.date();

const profileSchema = z
  .object({
    companyName: text(L.companyName),
    bizNo: text(L.bizNo),
    size: z.enum(["micro", "small", "medium", "large"]),
    region: z
      .string()
      .trim()
      .max(20)
      .refine((r) => r === "" || regionOf(r) !== null),
    // Optional: profiles and clients from before the field existed send none.
    district: z.string().trim().max(20).default(""),
    licenses: z.array(z.object({ code: required(L.licenseCode), name: text(L.licenseName) })).max(L.licenses),
    directProduction: z
      .array(
        z.object({
          product: required(L.product),
          validUntil: z
            .string()
            .trim()
            .refine((d) => d === "" || isoDate.safeParse(d).success),
        }),
      )
      .max(L.directProduction),
    creditGrade: z
      .string()
      .trim()
      .refine((g) => g === "" || CREDIT_GRADES.includes(g)),
    records: z
      .array(
        z.object({
          id: required(L.recordId),
          title: required(L.recordTitle),
          agency: text(L.recordAgency),
          amount: won,
          year: z.number().int().min(L.yearMin).max(L.yearMax),
          keywords: z.array(keyword).max(L.recordKeywords),
        }),
      )
      .max(L.records),
    interests: z.array(keyword).max(L.tags),
    excludes: z.array(keyword).max(L.tags),
    amountMin: won,
    amountMax: won,
    // Optional: profiles and clients from before the field existed send none.
    declarations: z.array(z.enum(DECLARATIONS)).max(DECLARATIONS.length * 2).default([]),
  })
  .refine((p) => p.amountMax > 0 && p.amountMin <= p.amountMax, { path: ["amountMax"], params: { range: true } })
  // A 시·군·구 must lie in the chosen 시·도.
  .refine((p) => p.district === "" || cleanDistrict(regionOf(p.region) ?? "", p.district) !== "", { path: ["district"] });

// ---- Korean messages ---------------------------------------------------------------

const FIELD: { [k: string]: string } = {
  companyName: "회사 이름",
  bizNo: "사업자등록번호",
  size: "기업 규모",
  region: "본점 소재지",
  district: "본점 소재 시·군·구",
  licenses: "등록 업종",
  directProduction: "직접생산확인",
  creditGrade: "신용등급",
  records: "수행 실적",
  interests: "관심 키워드",
  excludes: "제외 키워드",
  amountMin: "희망 금액대",
  amountMax: "희망 금액대",
  declarations: "공통 참가자격",
};

const ITEM: { [k: string]: string } = {
  code: "업종 코드",
  name: "업종 이름",
  product: "제품명",
  validUntil: "유효기간",
  id: "항목 번호",
  title: "사업명",
  agency: "발주기관",
  amount: "계약금액",
  year: "연도",
  keywords: "키워드",
};

/** 을/를, 은/는 by whether the last Hangul syllable has a final consonant. */
function josa(word: string, withBatchim: string, without: string): string {
  const last = word.charCodeAt(word.length - 1);
  const hangul = last >= 0xac00 && last <= 0xd7a3;
  return word + (hangul && (last - 0xac00) % 28 !== 0 ? withBatchim : without);
}

function describe(path: readonly PropertyKey[]): string {
  const [top, index, sub] = path;
  const field = FIELD[String(top)] ?? "프로필";
  if (typeof index !== "number") return field;
  const nth = `${field} ${index + 1}번째 항목`;
  return sub === undefined ? nth : `${nth}의 ${ITEM[String(sub)] ?? "값"}`;
}

function message(issue: z.core.$ZodIssue): string {
  const where = describe(issue.path);
  if (issue.code === "custom" && (issue.params as { range?: boolean } | undefined)?.range) {
    return "희망 금액대의 최대 금액은 0보다 크고 최소 금액 이상이어야 해요.";
  }
  if (issue.code === "too_small" && issue.origin === "string") return `${josa(where, "을", "를")} 입력해 주세요.`;
  if (issue.code === "too_big") {
    const max = Number(issue.maximum);
    if (issue.origin === "string") return `${josa(where, "은", "는")} ${max.toLocaleString("ko-KR")}자까지 입력할 수 있어요.`;
    if (issue.origin === "array") return `${josa(where, "은", "는")} ${max.toLocaleString("ko-KR")}개까지 저장할 수 있어요.`;
  }
  return `${josa(where, "을", "를")} 확인해 주세요.`;
}

// ---- parse -----------------------------------------------------------------------------

const uniq = (xs: string[]) => [...new Set(xs)];

/** The first item for each key, in order. */
function firstBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export type ProfileParse = { ok: true; profile: Profile } | { ok: false; error: string };

/** Untrusted input → a clean Profile, or the first problem as a Korean sentence. */
export function parseProfileInput(input: unknown): ProfileParse {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, error: first ? message(first) : "프로필 값을 확인해 주세요." };
  }
  const p = parsed.data;
  const seenIds = new Set<string>();
  return {
    ok: true,
    profile: {
      companyName: p.companyName,
      bizNo: p.bizNo,
      size: p.size,
      region: p.region === "" ? "" : (regionOf(p.region) ?? ""),
      district: cleanDistrict(regionOf(p.region) ?? "", p.district),
      licenses: firstBy(p.licenses, (l) => l.code).map((l) => ({ code: l.code, name: l.name || l.code })),
      directProduction: firstBy(p.directProduction, (d) => d.product).map((d) => ({
        product: d.product,
        validUntil: d.validUntil,
      })),
      creditGrade: p.creditGrade,
      records: p.records.map((r, i) => {
        const id = seenIds.has(r.id) ? `${r.id}-${i + 1}` : r.id;
        seenIds.add(id);
        return { id, title: r.title, agency: r.agency, amount: r.amount, year: r.year, keywords: uniq(r.keywords) };
      }),
      interests: uniq(p.interests),
      excludes: uniq(p.excludes),
      amountMin: p.amountMin,
      amountMax: p.amountMax,
      declarations: DECLARATIONS.filter((d) => p.declarations.includes(d)),
    },
  };
}
