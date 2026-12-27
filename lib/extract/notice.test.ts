import { describe, expect, it, vi } from "vitest";
import type { Requirement } from "../domain/types";
import { parseRequirements, toJson } from "../db/mappers";
import { NO_ATTACHMENTS, extractNotice, type CandidateRow, type NoticeDeps } from "./notice";
import type { ClaudeExtraction } from "./claude";
import type { DownloadResult } from "./download";
import type { ParseResult } from "./parse";

const API: Requirement[] = [
  { id: "license", title: "업종(면허) 제한", rule: { type: "license", anyOf: ["1468"] }, source: { kind: "api", label: "면허제한정보", quote: "소프트웨어사업자(컴퓨터관련서비스사업)/1468" } },
];

const NOTICE_TEXT = [
  "제3조(입찰참가자격)",
  "1. 「중소기업제품 구매촉진 및 판로지원에 관한 법률」에 따른 중소기업자간 경쟁제품으로, 중소기업자만 참가할 수 있습니다.",
  "2. 공고일 기준 최근 3년 이내 단일 계약금액 1억원 이상의 정보시스템 유지관리 실적이 있는 자",
].join("\n");

function row(overrides: Partial<CandidateRow> = {}): CandidateRow {
  return {
    id: "R26BK00000001-000",
    bid_no: "R26BK00000001",
    title: "2026년 통합민원시스템 유지관리 용역",
    agency: "가상시",
    demand_agency: null,
    contract_method: "협상에 의한 계약",
    est_price: 200_000_000,
    attachments: toJson([
      { name: "입찰공고문.hwp", url: "https://www.g2b.go.kr/f/1" },
      { name: "제안요청서.pdf", url: "https://www.g2b.go.kr/f/2" },
    ]),
    requirements: toJson(API),
    keywords: ["유지관리", "민원"],
    summary: null,
    scope: [],
    close_at: "2026-12-10T01:00:00Z",
    posted_at: "2026-11-30T00:30:00Z",
    updated_at: "2026-11-30T01:10:00.123456+00:00",
    requirements_status: "api_only",
    extraction_meta: null,
    notice_kind: "등록공고",
    ...overrides,
  };
}

const okDownload = async (): Promise<DownloadResult> => ({ ok: true, bytes: new Uint8Array([1]), contentType: null, filename: null, finalUrl: "u" });

const modelAnswer = {
  eligibilityFound: true,
  requirements: [
    {
      title: "중소기업자간 경쟁",
      rule: { type: "companySize", allowed: ["micro", "small", "medium"] },
      source: { label: "제3조 1항", quote: "중소기업자간 경쟁제품으로, 중소기업자만 참가할 수 있습니다." },
    },
    {
      title: "수행 실적",
      rule: { type: "record", keywords: ["유지관리"], minAmount: 100000000, withinYears: 3 },
      source: { label: "제3조 2항", quote: "최근 3년 이내 단일 계약금액 1억원 이상의 정보시스템 유지관리 실적이 있는 자" },
    },
    {
      title: "업종(면허) 제한",
      rule: { type: "license", codes: ["1468"] },
      source: { label: "제3조", quote: "제3조(입찰참가자격)" },
    },
  ],
  summary: "통합민원시스템 연간 유지관리.",
  scope: ["장애 대응", "정기 점검"],
  keywords: ["유지관리", "웹"],
};

const claudeOk = vi.fn(
  async (): Promise<ClaudeExtraction> => ({ ok: true, value: modelAnswer, model: "claude-haiku-5-5", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, stopReason: "end_turn" }),
);

const deps = (overrides: Partial<NoticeDeps> = {}): NoticeDeps => ({
  download: okDownload,
  parse: async (): Promise<ParseResult> => ({ ok: true, kind: "hwp", text: NOTICE_TEXT, chars: NOTICE_TEXT.length, cut: false }),
  claude: claudeOk,
  now: () => new Date("2026-11-30T03:00:00Z"),
  model: "claude-haiku-5-5",
  ...overrides,
});

describe("extractNotice", () => {
  it("reads the attachments, calls Claude once and merges the result", async () => {
    claudeOk.mockClear();
    const r = await extractNotice(row(), deps());
    expect(r.status).toBe("extracted");
    expect(claudeOk).toHaveBeenCalledTimes(1);
    const prompt = claudeOk.mock.calls[0] as unknown as [string];
    expect(prompt[0]).toContain('<document index="1" name="입찰공고문.hwp">');
    expect(prompt[0]).toContain("소프트웨어사업자(컴퓨터관련서비스사업)/1468");
    const update = r.update!;
    const reqs = parseRequirements(update.requirements);
    expect(reqs.map((x) => x.id)).toEqual(["license", "x-size", "x-record"]);
    expect(reqs[1].source).toMatchObject({ kind: "attachment", label: "입찰공고문.hwp 제3조 1항" });
    expect(update).toMatchObject({ requirements_status: "extracted", summary: "통합민원시스템 연간 유지관리.", scope: ["장애 대응", "정기 점검"], keywords: ["유지관리", "민원", "웹"] });
    expect(update.extraction_meta).toMatchObject({ model: "claude-haiku-5-5", truncated: false, dropped: 0, files: [{ name: "입찰공고문.hwp", status: "ok", kind: "hwp" }, { name: "제안요청서.pdf", status: "ok" }] });
  });

  it("marks truncated input and keeps the verdict open with a manual item", async () => {
    const r = await extractNotice(row(), deps({ maxInputChars: 120 }));
    expect(r.meta.truncated).toBe(true);
    expect(parseRequirements(r.update!.requirements).some((x) => x.id === "x-truncated")).toBe(true);
    expect(r.meta.files.find((f) => f.name === "제안요청서.pdf")?.sentChars).toBeLessThan(NOTICE_TEXT.length);
    expect(r.meta.excerptMissed).toBe(true);
  });

  it("does not add the manual item when only text without eligibility keywords was left out", async () => {
    const filler = Array.from({ length: 400 }, (_, i) => `과업 내용 ${i + 1}: 정기 점검과 장애 대응 절차를 수행한다.`).join("\n");
    const long = `${NOTICE_TEXT}\n${filler}`;
    const parse = async (): Promise<ParseResult> => ({ ok: true, kind: "hwp", text: long, chars: long.length, cut: false });
    const r = await extractNotice(row(), deps({ parse, maxInputChars: 8_000 }));
    expect(r.meta.truncated).toBe(true);
    expect(r.meta.excerptMissed).toBeUndefined();
    expect(parseRequirements(r.update!.requirements).some((x) => x.id === "x-truncated")).toBe(false);
  });

  it("records failed without calling Claude when there is nothing to read", async () => {
    const claude = vi.fn();
    const none = await extractNotice(row({ attachments: [] }), deps({ claude }));
    // No attachment is not a failure: nothing to retry here, the collector looks for late files.
    expect(none.status).toBe("unsupported");
    expect(none.update).toMatchObject({ requirements_status: "unsupported", extraction_meta: { error: NO_ATTACHMENTS } });
    expect(none.update).not.toHaveProperty("requirements");

    const scans = await extractNotice(row(), deps({ claude, parse: async () => ({ ok: false, status: "unsupported", kind: "pdf", error: "스캔" }) }));
    expect(scans.status).toBe("unsupported");

    const offline = await extractNotice(row(), deps({ claude, download: async () => ({ ok: false, status: "failed", error: "HTTP 503" }) }));
    expect(offline.status).toBe("failed");
    expect(offline.meta.files.every((f) => f.error === "HTTP 503")).toBe(true);

    const zipOnly = await extractNotice(row({ attachments: toJson([{ name: "첨부.7z", url: "https://www.g2b.go.kr/z" }]) }), deps({ claude }));
    expect(zipOnly.status).toBe("unsupported");
    expect(claude).not.toHaveBeenCalled();
  });

  it("records failed when Claude cannot answer, and leaves the row alone when the run must stop", async () => {
    const refused = await extractNotice(row(), deps({ claude: async () => ({ ok: false, model: "m", error: "거절", stopReason: "refusal" }) }));
    expect(refused).toMatchObject({ status: "failed", update: { requirements_status: "failed" } });
    expect(refused.meta.error).toBe("거절");

    const outage = await extractNotice(row(), deps({ claude: async () => ({ ok: false, model: "m", error: "Claude API 오류(HTTP 529)", stopRun: true }) }));
    expect(outage).toMatchObject({ update: null, status: null, stopRun: true });

    const badKey = await extractNotice(row(), deps({ claude: async () => ({ ok: false, model: "m", error: "인증 실패", stopRun: true, fatal: true }) }));
    expect(badKey.fatal).toBe("인증 실패");
  });

  it("marks a notice whose every failed file failed transiently as transient, and only then", async () => {
    const claude = vi.fn();
    const outage = await extractNotice(row(), deps({ claude, download: async () => ({ ok: false, status: "failed", error: "HTTP 503", transient: true }) }));
    expect(outage).toMatchObject({ status: "failed", transient: true, network: true, update: { requirements_status: "failed" } });
    expect(outage.meta.error).toBe("첨부 파일 서버의 일시 오류로 내려받지 못함");
    expect(outage.meta.files.every((f) => f.transient === true)).toBe(true);

    // One file unreadable for good (scanned), the other down for now: still worth a retry.
    let n = 0;
    const mixed = await extractNotice(
      row(),
      deps({
        claude,
        download: async () => (n++ === 0 ? okDownload() : { ok: false, status: "failed", error: "시간 초과(20초)", transient: true }),
        parse: async () => ({ ok: false, status: "unsupported", kind: "hwp", error: "배포용 문서" }),
      }),
    );
    expect(mixed).toMatchObject({ status: "failed", transient: true, network: true });

    // A 404 or a blocked host is not transient.
    let m = 0;
    const gone = await extractNotice(
      row(),
      deps({ claude, download: async () => (m++ === 0 ? { ok: false, status: "failed", error: "HTTP 404" } : { ok: false, status: "failed", error: "HTTP 503", transient: true }) }),
    );
    expect(gone.status).toBe("failed");
    expect(gone.transient).toBeUndefined();
    expect(gone.network).toBeUndefined();
    const blocked = await extractNotice(row(), deps({ claude, download: async () => ({ ok: false, status: "blocked", error: "허용하지 않는 호스트" }) }));
    expect(blocked.transient).toBeUndefined();

    // An error page instead of the file (often maintenance) is transient too, but not a
    // network failure: the server answered (a login or viewer page is often one notice's).
    const pageResult = async (): Promise<ParseResult> => ({ ok: false, status: "failed", error: "파일 대신 웹 페이지를 받음", transient: true });
    const page = await extractNotice(row(), deps({ claude, parse: pageResult }));
    expect(page).toMatchObject({ status: "failed", transient: true });
    expect(page.network).toBeUndefined();
    // One file an error page, the other timed out: transient, not only network-level.
    let k = 0;
    const pageAndTimeout = await extractNotice(
      row(),
      deps({ claude, parse: pageResult, download: async () => (k++ === 0 ? okDownload() : { ok: false, status: "failed", error: "시간 초과(20초)", transient: true }) }),
    );
    expect(pageAndTimeout).toMatchObject({ status: "failed", transient: true });
    expect(pageAndTimeout.network).toBeUndefined();
    expect(claude).not.toHaveBeenCalled();
  });

  it("writes a transient Claude failure (timeout, 5xx, 429) so the job can back off, and stops the run only when Claude says so", async () => {
    const timeout = await extractNotice(row(), deps({ claude: async () => ({ ok: false, model: "m", error: "Claude API 응답 시간 초과", stopRun: false, transient: true }) }));
    expect(timeout).toMatchObject({ status: "failed", transient: true, network: true, update: { requirements_status: "failed" } });
    expect(timeout.stopRun).toBeUndefined();

    const limited = await extractNotice(row(), deps({ claude: async () => ({ ok: false, model: "m", error: "Claude API 요청 한도 초과(HTTP 429)", stopRun: true, transient: true }) }));
    expect(limited).toMatchObject({ status: "failed", transient: true, network: true, stopRun: true, update: { requirements_status: "failed" } });
    expect(limited.update).not.toHaveProperty("requirements");
  });

  it("does not write when the job's deadline passed during the downloads", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const r = await extractNotice(row(), deps({ signal: ctl.signal }));
    expect(r.update).toBeNull();
  });
});
