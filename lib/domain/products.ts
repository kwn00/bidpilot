// 직접생산확인 세부품명: how a notice's wording is read and checked against the
// certificates in a profile. Pure and deterministic; match.ts calls
// checkDirectProduction for every directProduction requirement.
//
// Notices write the 세부품명 in many ways (stored product values, December 2026):
//   정보시스템유지관리서비스                                   one 품명
//   정보시스템유지관리서비스또는소프트웨어유지및지원서비스            any one of them
//   정보시스템개발서비스(8111159901)                          with the 세부품명번호
//   패키지소프트웨어개발및도입서비스(세부품명번호:8111159801)또는…   number with a label
//   A,B,C중하나이상 / A,B,C중하나                              any one, listed
//   A,B(동시충족)                                            all of them
//   A및B / A와B                                              both, it seems (left to 확인)
//   A,B                                                      unclear: one or all
//   정보시스템유지관리 / 소프트웨어유지및지원                       short for …서비스
//   정보시스템유지관리용역서비스                                 a stray 용역
// Comparing the whole text with a profile's 품명 failed every one but the first.

import { KNOWN_DP_PRODUCTS } from "./catalog";
import type { CheckStatus, DirectProduction } from "./types";

/** How the 품명 in one requirement combine. */
export type ProductMode =
  /** a single 품명 */
  | "one"
  /** "또는", "중 하나": any one of them */
  | "any"
  /** "동시충족", "모두": every one of them */
  | "all"
  /** "및", "와": both, read as all but not certain */
  | "both"
  /** "A,B" with no word on how they combine */
  | "list";

export interface ProductSpec {
  mode: ProductMode;
  /** Canonical 품명 (see canonicalProduct), in the order written, without duplicates. */
  names: string[];
}

const KNOWN = new Set(KNOWN_DP_PRODUCTS);

/** 세부품명번호 in parentheses: "(8111159901)", "(세부품명번호:8111159801)". */
const CODE_PARENS = /\((?:세부품명번호|품명번호|번호)?[:：]?\d{8,10}\)/g;
const ANY_TAIL = /(?:중|가운데)(?:하나|한개|1개|택일)(?:이상)?(?:을|를)?(?:보유|등록)?$/;
const ALL_TAIL = /\(?(?:동시충족|모두충족|모두보유)\)?$|(?:을|를)?모두(?:보유)?$/;

/** Whitespace and 세부품명번호 removed. */
function compact(text: string): string {
  return text.replace(/\s+/g, "").replace(CODE_PARENS, "");
}

/**
 * The 품명 a notice or profile writes, in one spelling: no spaces, no 세부품명번호,
 * "…용역서비스" as "…서비스", and a known 품명 written without its "서비스"
 * ("정보시스템유지관리") as the known one. "소프트웨어엔지니어링업(정보시스템개발서비스)"
 * becomes the known 품명 in its parentheses. Anything else is kept as written.
 */
export function canonicalProduct(text: string): string {
  let n = compact(text).replace(/용역서비스$/, "서비스").replace(/용역$/, "");
  if (KNOWN.has(n)) return n;
  if (KNOWN.has(`${n}서비스`)) return `${n}서비스`;
  const inner = [...n.matchAll(/\(([^()]+)\)/g)].map((m) => m[1]!).find((x) => KNOWN.has(x));
  if (inner) return inner;
  n = n.replace(/[,，]+$/, "");
  return n;
}

const isKnown = (text: string) => KNOWN.has(canonicalProduct(text));

/** `text` split at 및/와/과 into known 품명 only, else null ("소프트웨어유지및지원서비스" stays whole). */
function splitKnown(text: string): string[] | null {
  if (isKnown(text)) return [text];
  for (const m of text.matchAll(/및|와|과/g)) {
    const left = text.slice(0, m.index);
    if (!isKnown(left)) continue;
    const rest = splitKnown(text.slice(m.index + m[0].length));
    if (rest) return [left, ...rest];
  }
  return null;
}

const unique = (names: string[]) => [...new Set(names.map(canonicalProduct).filter((n) => n !== ""))];

/** How the 품명 written in a directProduction requirement combine. */
export function parseProducts(product: string): ProductSpec {
  let s = compact(product);
  let tail: "any" | "all" | null = null;
  if (ANY_TAIL.test(s)) {
    tail = "any";
    s = s.replace(ANY_TAIL, "");
  } else if (ALL_TAIL.test(s)) {
    tail = "all";
    s = s.replace(ALL_TAIL, "");
  }

  const alternatives = s.split("또는").filter((p) => p !== "");
  if (alternatives.length > 1) {
    return { mode: tail === "all" ? "all" : "any", names: unique(alternatives.flatMap((p) => p.split(/[,，]/))) };
  }
  const listed = s.split(/[,，]/).filter((p) => p !== "");
  if (listed.length > 1) {
    const names = unique(listed);
    return { mode: names.length === 1 ? "one" : (tail ?? "list"), names };
  }
  const joined = splitKnown(s);
  if (joined && joined.length > 1) {
    const names = unique(joined);
    return { mode: names.length === 1 ? "one" : tail === "any" ? "any" : tail === "all" ? "all" : "both", names };
  }
  return { mode: "one", names: unique([s]) };
}

export interface ProductCheck {
  status: CheckStatus;
  note: string;
}

export interface ProductCtx {
  /** KST date, YYYY-MM-DD */
  today: string;
  /** KST date of the bid deadline, YYYY-MM-DD */
  due: string;
}

const dotted = (iso: string) => iso.replaceAll("-", ".");

/** One held certificate against the dates; `name` is set when the requirement names several 품명. */
function certCheck(cert: DirectProduction, name: string | null, ctx: ProductCtx): ProductCheck {
  const what = name ? `직접생산확인(${name})` : "직접생산확인";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cert.validUntil)) return { status: "unknown", note: `${what} 유효기간이 입력되지 않음` };
  if (cert.validUntil < ctx.today) return { status: "fail", note: `${what} 유효기간 만료(${dotted(cert.validUntil)})` };
  if (cert.validUntil < ctx.due) {
    const prefix = name ? `${what}: ` : "";
    return { status: "unknown", note: `${prefix}입찰 마감(${dotted(ctx.due)}) 전에 유효기간 만료(${dotted(cert.validUntil)}). 갱신 여부 확인` };
  }
  return { status: "pass", note: `${what} 유효(~${dotted(cert.validUntil)})` };
}

const RANK: Record<CheckStatus, number> = { pass: 0, unknown: 1, fail: 2 };
const best = (checks: ProductCheck[]) => checks.reduce((a, b) => (RANK[b.status] < RANK[a.status] ? b : a));
const worst = (checks: ProductCheck[]) => checks.reduce((a, b) => (RANK[b.status] > RANK[a.status] ? b : a));

/**
 * A directProduction requirement against the profile's certificates.
 * - one / any: settled by the best certificate among the 품명 named; none held is 미충족.
 * - all ("동시충족", "모두"): every 품명 needed; one missing is 미충족.
 * - both ("및", "와") and list ("A,B"): holding every one settles it; holding
 *   some leaves it 확인필요 (the notice may mean either); holding none is 미충족.
 */
export function checkDirectProduction(product: string, certs: readonly DirectProduction[], ctx: ProductCtx): ProductCheck {
  const spec = parseProducts(product);
  const held = new Map<string, DirectProduction>();
  for (const c of certs) {
    const key = canonicalProduct(c.product);
    if (!held.has(key)) held.set(key, c);
  }
  const checks = spec.names.map((name) => {
    const cert = held.get(name);
    return cert ? certCheck(cert, spec.names.length > 1 ? name : null, ctx) : null;
  });
  const have = checks.filter((c): c is ProductCheck => c !== null);
  const missing = spec.names.filter((_, i) => checks[i] === null);
  const joined = (names: string[], word: string) => names.join(word);

  if (have.length === 0) {
    const word = spec.mode === "any" || spec.mode === "list" ? " 또는 " : ", ";
    return { status: "fail", note: `직접생산확인 증명서(${joined(spec.names, word)}) 없음` };
  }
  if (spec.mode === "one" || spec.mode === "any") return best(have);
  if (missing.length === 0) return worst(have);
  if (spec.mode === "all") {
    return { status: "fail", note: `직접생산확인 증명서(${joined(missing, ", ")}) 없음. ${joined(spec.names, ", ")} 모두 필요` };
  }
  const how = spec.mode === "both" ? "모두 필요한지" : "하나만 있어도 되는지";
  const usable = best(have);
  if (usable.status === "fail") return usable;
  return {
    status: "unknown",
    note: `나열된 품명(${joined(spec.names, ", ")}) 중 ${joined(missing, ", ")} 없음. ${how} 공고문에서 확인`,
  };
}
