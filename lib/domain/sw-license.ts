// 소프트웨어사업자 신고 sentences that the attachment reader left as 확인필요.
//
// Notices often require "소프트웨어 진흥법에 따른 소프트웨어사업자(컴퓨터관련서비스사업)로
// 신고(등록)한 업체" without writing the 업종코드. That is 업종 1468, which 나라장터
// files as 소프트웨어사업자(컴퓨터관련서비스사업); the extraction prompt asks for a code,
// so these came back as manual items (46 open notices in December 2026).
// readSwBusinessRequirement turns such an item into the rule it states, from its
// quote alone, when the quote says nothing else that needs a person to read it.
// The mappers apply it when a notice is read, so stored results need no re-extraction.

import type { Requirement } from "./types";

/** 소프트웨어사업자(컴퓨터관련서비스사업) */
const SW_SERVICE_CODE = "1468";

/** Words that mean the sentence is about something other than the 신고 itself. */
const OTHER_TOPIC =
  /확인서|증명서|일반현황|현황확인|결산|수행실적|제한금액|대기업|중견|공동수급|분담|하도급|중소소프트웨어|하한|또는|이거나|감리|정보통신공사|보안관제|정보보호|디지털콘텐츠|패키지|데이터베이스|이러닝|해당하는/;

/**
 * The rule a 소프트웨어사업자 신고 item states, or the item unchanged:
 * - 컴퓨터관련서비스(사업) named → license 1468
 * - no 사업 구분 named → the 공통 조항 swBusiness (settled by holding 1468)
 * Only manual items are read, and only when the quote is a plain 신고·등록 sentence:
 * another 사업 구분, an alternative ("또는"), the 일반현황 관리확인서 or 결산 신고,
 * 대기업·공동수급·하도급 limits, or any 4-digit code other than 1468 leaves it as it was.
 */
export function readSwBusinessRequirement(req: Requirement): Requirement {
  if (req.rule.type !== "manual") return req;
  const q = req.source.quote.replace(/\s+/g, "");
  if (!/소프트웨어사업/.test(q) || OTHER_TOPIC.test(q)) return req;
  const codes = q.match(/\d{4,}/g) ?? [];
  if (codes.some((c) => c !== SW_SERVICE_CODE)) return req;
  // "소프트웨어사업자(컴퓨터관련서비스사업)" alone is how quotes often end: the 신고 is implied.
  if (/컴퓨터관련서비스/.test(q)) return { ...req, rule: { type: "license", anyOf: [SW_SERVICE_CODE] } };
  // No 사업 구분: "소프트웨어사업자로 신고한 업체". A parenthesis after 사업자 names one.
  if (/소프트웨어사업자\(/.test(q) || codes.length > 0) return req;
  if (/소프트웨어사업자(?:로|으로)?(?:신고|등록)/.test(q)) return { ...req, rule: { type: "general", clause: "swBusiness" } };
  return req;
}
