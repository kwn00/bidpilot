import { describe, expect, it } from "vitest";
import { matchBid } from "../domain/match";
import { demoProfile, getDemoData } from "../demo";
import { DRAFT_SYSTEM, MEMO_SYSTEM, draftPrompt, memoPrompt, methodName } from "./prompts";

const NOW = new Date("2026-11-30T03:00:00Z");
const data = getDemoData(NOW);
const profile = demoProfile(NOW);
const byMethod = (method: string) => data.bids.find((b) => b.method === method)!;

describe("draftPrompt", () => {
  it("asks for a 기술제안서 목차 on negotiation notices, from facts only", () => {
    const bid = byMethod("negotiation");
    const p = draftPrompt(matchBid(bid, profile, NOW), profile);
    expect(p.system).toBe(DRAFT_SYSTEM);
    expect(p.system).toContain("[확인 필요]");
    expect(p.system).toContain("투찰 금액");
    expect(p.user).toContain("기술제안서 목차");
    expect(p.user).toContain(bid.title);
    expect(p.user).toContain(profile.companyName);
    const facts = JSON.parse(p.user.slice(p.user.indexOf("{")));
    expect(facts.참가자격.length).toBeGreaterThan(0);
    expect(facts.우리회사.수행실적.length).toBe(profile.records.length);
  });

  it("asks for a checklist without a price on qualification notices", () => {
    const p = draftPrompt(matchBid(byMethod("qualification"), profile, NOW), profile);
    expect(p.user).toContain("제출 서류 준비 목록");
    expect(p.user).toContain("투찰 금액은 추천하지 마세요");
  });

  it("marks missing facts instead of inventing them", () => {
    const bid = { ...byMethod("negotiation"), estPrice: null, summary: "", scope: [] };
    const empty = { ...profile, companyName: "", region: "", creditGrade: "", records: [] };
    const facts = JSON.parse(draftPrompt(matchBid(bid, empty, NOW), empty).user.split("사실(JSON):\n")[1]);
    expect(facts.추정가격).toBe("미공개");
    expect(facts.사업요약).toBe("[확인 필요]");
    expect(facts.과업범위).toEqual(["[확인 필요]"]);
    expect(facts.우리회사.회사명).toBe("[확인 필요]");
  });

  it("passes the 공통 참가자격 the company confirmed, and marks the rest", () => {
    const bid = byMethod("negotiation");
    const some = { ...profile, declarations: ["registration" as const] };
    const facts = JSON.parse(draftPrompt(matchBid(bid, some, NOW), some).user.split("사실(JSON):\n")[1]);
    expect(facts.우리회사.공통참가자격확인).toEqual([
      "입찰참가자격 등록: 확인함",
      "입찰 참가 제한 사유 없음: [확인 필요]",
      "대기업·중견기업·상호출자제한기업집단 아님: [확인 필요]",
    ]);
  });

  it("does not tell Claude a 중견·대기업 profile confirmed it is not a 대기업", () => {
    const bid = byMethod("negotiation");
    const large = { ...profile, size: "large" as const, declarations: ["conglomerate" as const] };
    const facts = JSON.parse(draftPrompt(matchBid(bid, large, NOW), large).user.split("사실(JSON):\n")[1]);
    expect(facts.우리회사.공통참가자격확인).toContain("대기업·중견기업·상호출자제한기업집단 아님: [확인 필요]");
  });

  it("names other contract methods as published", () => {
    expect(methodName({ method: "other", contractMethodName: "2단계 경쟁" })).toBe("2단계 경쟁");
    expect(methodName({ method: "negotiation" })).toBe("협상에 의한 계약");
  });
});

describe("memoPrompt", () => {
  it("asks for one paragraph and closes according to the verdict", () => {
    const m = matchBid(byMethod("negotiation"), profile, NOW);
    const p = memoPrompt(m, profile);
    expect(p.system).toBe(MEMO_SYSTEM);
    expect(p.system).toContain("한 문단");
    expect(p.user).toContain("4~5문장");
    const facts = JSON.parse(p.user.split("사실(JSON):\n")[1]);
    expect(facts.판정).toBeTruthy();
    expect(facts["참가자격 요약"]).toMatch(/\d+개 항목 중 \d+개 충족/);
  });
});
