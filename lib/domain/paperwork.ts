// What a 확인필요 item from the attachments is really about.
//
// The attachment reader leaves an item as manual (확인필요) whenever it cannot
// state a rule. In December 2026 about a fifth of those items on open SW
// notices were not questions about the company at all:
// - documents to obtain from someone else, such as a 제조사 기술지원확약서 or the
//   하도급대금 직불조건부 확약서 (still 확인필요: whether the company can get one
//   is not in the profile)
// - pledges every bidder signs, such as the 청렴계약이행서약서 or a 확약 that it
//   accepts the 선정·평가 방식 (nothing to check; the company only has to submit it)
// - items the reader itself says are 평가·배점 items, not 참가자격
// manualKind tells them apart from the item's own words, so stored results need
// no re-extraction. Anything it is unsure of stays an ordinary 확인필요 item.

import type { Requirement } from "./types";

/**
 * - `document`: a document to obtain and submit; still decides the verdict
 * - `pledge`: a pledge any bidder can sign; listed as 준비할 서류, not checked
 * - `notRequirement`: an evaluation item, not a 참가자격; shown apart, not checked
 */
export type ManualKind = "document" | "pledge" | "notRequirement";

const squash = (s: string) => s.replace(/\s+/g, "");

/** The reason names an evaluation item… */
const EVALUATION = /배점|평가항목|정량평가|평가기준/;
/** …and says it is not a 참가자격. */
const NOT_ELIGIBILITY = /참가자격(?:이|으로|요건이|요건으로|조항으로)?(?:아니|아님|명시되지|명시돼있지|규정되지)/;
/** …unless the reader was unsure ("참가자격인지 평가항목인지", "불분명") or names another condition to check by hand. */
const UNSURE = /인지|불분명|불명확|명확하지|수동확인|공동수급/;

/** 청렴계약이행서약서(각서), 선정·평가 방식에 이의가 없음을 확약. */
const PLEDGE = /청렴계약|이의(?:가|는|를)?없(?:음|다|으)/;
/** A pledge sentence that is also about something the company has to have or be. */
const PLEDGE_OTHER = /확인서|중소기업|직접생산|실적|기술지원|하도급|직불|수의계약|이해충돌|부정당|공동수급|담합|제재/;

/** 제조사 기술지원확약서·협약, 물품공급 확약서, 하도급대금 직불조건부 확약서. */
const DOCUMENT = /기술지원(?:확약|협약)|물품공급.{0,6}(?:확약|협약)|직불/;
/** Titles that name a capability (인력, 자격, 상주, 라이선스) rather than the document. */
const DOCUMENT_OTHER = /보유|상주|경력|자격|공동수급|라이선스|인력/;

/** Completeness markers the extractor adds (lib/extract/merge.ts): 읽지 못한 첨부 문서 and the like. */
const MARKER = /^x-(?:unread|truncated|dropped|no-clause)(?:-\d+)?$/;

/**
 * What a manual item is about, or null for an ordinary 확인필요 item.
 * The extractor's completeness markers are never reclassified (nor are the
 * engine's own items, whose wording matches none of the patterns).
 */
export function manualKind(req: Requirement): ManualKind | null {
  if (req.rule.type !== "manual" || MARKER.test(req.id)) return null;
  const reason = squash(req.rule.reason);
  if (EVALUATION.test(reason) && NOT_ELIGIBILITY.test(reason) && !UNSURE.test(reason)) return "notRequirement";
  const title = squash(req.title);
  const text = title + squash(req.source.quote);
  if (PLEDGE.test(text) && !PLEDGE_OTHER.test(text)) return "pledge";
  if (DOCUMENT.test(text) && !DOCUMENT_OTHER.test(title)) return "document";
  return null;
}
