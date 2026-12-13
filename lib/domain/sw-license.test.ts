import { describe, expect, it } from "vitest";
import { readSwBusinessRequirement } from "./sw-license";
import type { Requirement } from "./types";

const manual = (quote: string): Requirement => ({
  id: "x-manual",
  title: "소프트웨어사업자 등록",
  rule: { type: "manual", reason: "업종코드가 문서에 없어 확인 필요" },
  source: { kind: "attachment", label: "입찰공고문", quote },
});

const rule = (quote: string) => readSwBusinessRequirement(manual(quote)).rule;
const LICENSE = { type: "license", anyOf: ["1468"] };
const SW_BUSINESS = { type: "general", clause: "swBusiness" };

describe("readSwBusinessRequirement", () => {
  // Sentences of the kind that stayed 확인필요 in December 2026 (E2E), written fresh here.
  it.each([
    "「소프트웨어 진흥법」제58조에 의한 소프트웨어사업자(컴퓨터관련서비스사업)로 신고를 필한 자",
    "「소프트웨어 진흥법」에 따른 소프트웨어사업자(컴퓨터관련서비스업)로 등록한 업체",
    "소프트웨어사업자 (컴퓨터관련서비스 사업부문)로 등록을 필한 업체",
    "공고일 현재 「소프트웨어 진흥법」에 의한 소프트웨어사업자(사업분야: 컴퓨터관련서비스사업)로 신고를 필한 업체",
    "소프트웨어사업자(컴퓨터관련서비스사업 : 업종코드 1468)로 등록한 업체",
    "소프트웨어사업자(컴퓨터관련서비스사업)를 필하고",
    "「소프트웨어 진흥법」에 따른 소프트웨어사업자(컴퓨터관련서비스 사업)",
    "제58조(소프트웨어사업자 실적 등 관리)에 따른 소프트웨어사업자(분야 : 컴퓨터 관련 서비스 사업)로 신고한 업체",
  ])("reads %s as 업종 1468", (quote) => {
    expect(rule(quote)).toEqual(LICENSE);
  });

  it.each([
    "「소프트웨어 진흥법」제58조에 의거 소프트웨어사업자로 신고한 업체",
    "입찰공고일 현재 「소프트웨어 진흥법」에 의거한 소프트웨어 사업자 신고 업체",
  ])("reads %s, with no 사업 구분, as the 소프트웨어사업자 신고 clause", (quote) => {
    expect(rule(quote)).toEqual(SW_BUSINESS);
  });

  it.each([
    "최근 결산 신고된 소프트웨어사업자 일반 현황 관리확인서 1부",
    "대기업인 소프트웨어사업자와 공동수급체 구성을 제한함",
    "소프트웨어사업자(컴퓨터관련서비스사업) 또는 소프트웨어개발·공급업 등 관련 사업자 신고를 필한 업체",
    "소프트웨어사업자(컴퓨터관련서비스사업)와 정보통신공사업(0036)을 모두 등록한 업체",
    "소프트웨어사업자(디지털콘텐츠개발서비스사업)로 신고한 업체",
    "소프트웨어사업자(데이터베이스제작및검색서비스사업)로 등록한 업체",
    "소프트웨어 진흥법 제2조 제4호에 의거 소프트웨어사업자에 해당하는 업체",
    "「소프트웨어 진흥법」 제58조에 따라 소프트웨어사업자",
    "소프트웨어사업(컴퓨터 관련 서비스사업)의 신고를 필한 자로서 최근년도 결산신고가 완료된 사업자",
    "소프트웨어사업자(컴퓨터관련서비스사업) 일반 현황 관리신청을 필한 자",
    "하도급의 경우 「소프트웨어 진흥법」 제51조에 따라 사전승인을 받아야 함",
  ])("leaves %s to 확인", (quote) => {
    expect(rule(quote)).toEqual({ type: "manual", reason: "업종코드가 문서에 없어 확인 필요" });
  });

  it("reads manual items only and keeps the rest of the item", () => {
    const lic: Requirement = { ...manual("소프트웨어사업자(컴퓨터관련서비스사업)로 신고한 업체"), rule: { type: "license", anyOf: ["1426"] } };
    expect(readSwBusinessRequirement(lic)).toBe(lic);
    const out = readSwBusinessRequirement(manual("소프트웨어사업자(컴퓨터관련서비스사업)로 신고한 업체"));
    expect(out).toMatchObject({ id: "x-manual", title: "소프트웨어사업자 등록", source: { kind: "attachment", label: "입찰공고문" } });
  });
});
