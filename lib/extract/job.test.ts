import { describe, expect, it } from "vitest";
import type { AdminClient } from "../supabase/admin";
import { toJson } from "../db/mappers";
import { attemptsOf, describeExtract, MAX_ATTEMPTS, runExtract } from "./job";
import type { CandidateRow } from "./notice";
import type { ClaudeExtraction } from "./claude";

// A tiny stand-in for the supabase-js query builder: records every call
// chain and answers from `respond`.
interface Call {
  table: string;
  op: "select" | "insert" | "update";
  payload?: unknown;
  filters: [string, ...unknown[]][];
}

function fakeDb(respond: (c: Call) => { data?: unknown; error?: { message: string } | null }) {
  const calls: Call[] = [];
  const builder = (call: Call) => {
    const b: { [k: string]: unknown } = {};
    for (const m of ["eq", "in", "gt", "gte", "lt", "or", "order", "limit", "select", "single"]) {
      b[m] = (...args: unknown[]) => {
        if (m !== "select" || call.op !== "select") call.filters.push([m, ...args]);
        return b;
      };
    }
    b.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
      try {
        resolve({ data: null, error: null, ...respond(call) });
      } catch (e) {
        reject(e);
      }
    };
    return b;
  };
  const db = {
    from(table: string) {
      return {
        select: (cols: string) => {
          const call: Call = { table, op: "select", payload: cols, filters: [] };
          calls.push(call);
          return builder(call);
        },
        insert: (payload: unknown) => {
          const call: Call = { table, op: "insert", payload, filters: [] };
          calls.push(call);
          return builder(call);
        },
        update: (payload: unknown) => {
          const call: Call = { table, op: "update", payload, filters: [] };
          calls.push(call);
          return builder(call);
        },
      };
    },
  };
  return { db: db as unknown as AdminClient, calls };
}

const TEXT = "제3조(입찰참가자격) 공고일 기준 최근 3년 이내 단일 계약금액 1억원 이상의 정보시스템 유지관리 실적이 있는 자";

function candidate(id: string, updated = "2026-11-30T01:10:00+00:00"): CandidateRow {
  return {
    id,
    bid_no: id.split("-")[0],
    title: `${id} 유지관리 용역`,
    agency: "가상시",
    demand_agency: null,
    contract_method: null,
    est_price: null,
    attachments: toJson([{ name: "입찰공고문.hwp", url: `https://www.g2b.go.kr/${id}` }]),
    requirements: [],
    keywords: [],
    summary: null,
    scope: [],
    // Far ahead, so tests that run on the real clock keep finding it open.
    close_at: "2099-12-10T01:00:00Z",
    posted_at: "2026-11-29T00:00:00Z",
    updated_at: updated,
    requirements_status: "api_only",
    extraction_meta: null,
    notice_kind: "등록공고",
  };
}

/** Answers for a normal run: no recent run, run row 7, `rows` as the queue, every write lands. */
const normalDb = (rows: CandidateRow[]) =>
  fakeDb((c) => {
    if (c.table === "collection_runs" && c.op === "select") return { data: [] };
    if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 7 } };
    if (c.table === "bids_current" && c.op === "select") return { data: rows };
    if (c.table === "bids" && c.op === "update") return { data: [{ id: c.filters.find((f) => f[0] === "eq" && f[1] === "id")?.[2] }] };
    return {};
  });

const notReadable = {
  download: async () => ({ ok: false as const, status: "failed" as const, error: "HTTP 503" }),
  parse: async () => ({ ok: true as const, kind: "hwp" as const, text: "", chars: 0, cut: false }),
  claude: async (): Promise<ClaudeExtraction> => ({ ok: true, value: {}, model: "m", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, stopReason: "end_turn" }),
  model: "claude-haiku-5-5",
};

const answer = {
  eligibilityFound: true,
  requirements: [
    { title: "수행 실적", rule: { type: "record", keywords: ["유지관리"], minAmount: 100000000, withinYears: 3 }, source: { label: "제3조", quote: "최근 3년 이내 단일 계약금액 1억원 이상의 정보시스템 유지관리 실적이 있는 자" } },
  ],
  summary: "유지관리.",
  scope: [],
  keywords: [],
};

const deps = (claude: () => Promise<ClaudeExtraction>) => ({
  download: async () => ({ ok: true as const, bytes: new Uint8Array([1]), contentType: null, filename: null, finalUrl: "u" }),
  parse: async () => ({ ok: true as const, kind: "hwp" as const, text: TEXT, chars: TEXT.length, cut: false }),
  claude,
  model: "claude-haiku-5-5",
});

const ok = async (): Promise<ClaudeExtraction> => ({ ok: true, value: answer, model: "claude-haiku-5-5", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, stopReason: "end_turn" });

describe("runExtract", () => {
  it("queries current, open, retryable notices most urgent first, writes results conditionally and records the run", async () => {
    const rows = [candidate("A-000"), candidate("B-000"), candidate("C-000")];
    const { db, calls } = fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "select") return { data: [] };
      if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 7 } };
      if (c.table === "bids_current" && c.op === "select") return { data: rows };
      if (c.table === "bids" && c.op === "update") {
        const id = c.filters.find((f) => f[0] === "eq" && f[1] === "id")?.[2];
        return { data: id === "B-000" ? [] : [{ id }] }; // B changed meanwhile
      }
      return {};
    });
    const s = await runExtract({ db, deps: deps(ok), now: new Date("2026-11-30T03:40:00Z"), log: () => undefined });
    expect(s).toMatchObject({ status: "ok", candidates: 3, processed: 3, written: 2, conflicts: 1, deferred: 0, calls: 3, byStatus: { extracted: 3 } });

    const query = calls.find((c) => c.table === "bids_current" && c.op === "select")!;
    expect(query.filters).toContainEqual(["eq", "cancelled", false]);
    expect(query.filters).toContainEqual(["in", "requirements_status", ["pending", "api_only", "failed"]]);
    expect(query.filters).toContainEqual(["or", "requirements_status.neq.failed,extraction_meta->>attempts.is.null,extraction_meta->>attempts.in.(0,1,2)"]);
    // At least 2 hours before the deadline; nothing the collector wrote in the last 5 minutes.
    expect(query.filters).toContainEqual(["gte", "close_at", "2026-11-30T05:40:00.000Z"]);
    expect(query.filters).toContainEqual(["lt", "updated_at", "2026-11-30T03:35:00.000Z"]);
    expect(query.filters).toContainEqual(["order", "close_at", { ascending: true }]);
    expect(query.filters).toContainEqual(["limit", 80]);

    const write = calls.find((c) => c.table === "bids" && c.op === "update")!;
    expect(write.filters).toContainEqual(["eq", "updated_at", "2026-11-30T01:10:00+00:00"]);
    expect(write.payload).toMatchObject({ requirements_status: "extracted" });

    const finish = calls.filter((c) => c.table === "collection_runs" && c.op === "update").pop()!;
    expect(finish.payload).toMatchObject({ fetched: 3, kept: 3, upserted: 2, status: "ok" });
    expect(describeExtract(s)).toContain("3 candidates");
  });

  it("stops calling Claude after an API outage and leaves the rest for the next run", async () => {
    const rows = [candidate("A-000"), candidate("B-000"), candidate("C-000"), candidate("D-000")];
    const { db } = fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 1 } };
      if (c.table === "bids_current" && c.op === "select") return { data: rows };
      if (c.op === "update") return { data: [{ id: "x" }] };
      return { data: [] };
    });
    let n = 0;
    const flaky = async (): Promise<ClaudeExtraction> => {
      n++;
      return { ok: false, model: "m", error: "Claude API 오류(HTTP 529)", stopRun: true };
    };
    const s = await runExtract({ db, deps: deps(flaky), log: () => undefined });
    expect(s.status).toBe("ok");
    expect(s.written).toBe(0);
    expect(s.deferred).toBe(4);
    expect(n).toBeLessThanOrEqual(3); // at most the in-flight workers
    expect(s.note).toContain("529");
  });

  it("marks the run as an error when the API key is rejected", async () => {
    const { db } = fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 1 } };
      if (c.table === "bids_current" && c.op === "select") return { data: [candidate("A-000")] };
      return { data: [] };
    });
    const s = await runExtract({ db, deps: deps(async () => ({ ok: false, model: "m", error: "Claude API 인증 실패(HTTP 401)", stopRun: true, fatal: true })), log: () => undefined });
    expect(s.status).toBe("error");
  });

  it("skips when another extract run is still running, after closing rows a killed run left running", async () => {
    const { db, calls } = fakeDb((c) => (c.table === "collection_runs" && c.op === "select" ? { data: [{ id: 3 }] } : {}));
    const s = await runExtract({ db, deps: deps(ok), log: () => undefined });
    expect(s.status).toBe("skipped");
    expect(calls.some((c) => c.op === "insert")).toBe(false);
    const expire = calls.find((c) => c.table === "collection_runs" && c.op === "update")!;
    expect(expire.payload).toMatchObject({ status: "error", error: "시간 초과로 중단됨" });
    expect(expire.filters).toContainEqual(["eq", "job", "extract"]);
    expect(expire.filters).toContainEqual(["eq", "status", "running"]);
  });

  it("counts failed attempts and gives up after the third", async () => {
    const first = candidate("A-000");
    const second = { ...candidate("B-000"), requirements_status: "failed" as const, extraction_meta: toJson({ attempts: 1, error: "HTTP 503" }) };
    const third = { ...candidate("C-000"), requirements_status: "failed" as const, extraction_meta: toJson({ attempts: 2, error: "HTTP 503" }) };
    const { db, calls } = normalDb([first, second, third]);
    const s = await runExtract({ db, deps: notReadable, log: () => undefined });
    expect(s).toMatchObject({ processed: 3, written: 3, gaveUp: 1, byStatus: { failed: 3 }, calls: 0 });
    const meta = (id: string) => (calls.find((c) => c.table === "bids" && c.op === "update" && c.filters.some((f) => f[2] === id))!.payload as { extraction_meta: { attempts: number; last_error: string; gave_up?: boolean } }).extraction_meta;
    expect(meta("A-000")).toMatchObject({ attempts: 1, last_error: "첨부 문서를 읽지 못함" });
    expect(meta("A-000").gave_up).toBeUndefined();
    expect(meta("B-000")).toMatchObject({ attempts: 2 });
    expect(meta("C-000")).toMatchObject({ attempts: 3, gave_up: true });
    expect(describeExtract(s)).toContain("gave up 1");
  });

  it("never picks a cancelled, nearly closed or exhausted notice (client-side check of the query)", async () => {
    const rows = [
      { ...candidate("A-000"), notice_kind: "취소공고" },
      { ...candidate("B-000"), close_at: "2026-11-30T04:00:00Z" },
      { ...candidate("C-000"), requirements_status: "failed" as const, extraction_meta: toJson({ attempts: MAX_ATTEMPTS }) },
      { ...candidate("D-000"), requirements_status: "failed" as const, extraction_meta: toJson({ error: "older failure" }) },
    ];
    const { db } = normalDb(rows);
    const s = await runExtract({ db, deps: deps(ok), now: new Date("2026-11-30T03:40:00Z"), log: () => undefined });
    expect(s).toMatchObject({ candidates: 1, written: 1 });
  });

  it("reads bids when bids_current is missing (0004 not applied)", async () => {
    const lines: string[] = [];
    const { db, calls } = fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 1 } };
      if (c.table === "bids_current") return { error: { message: "Could not find the table 'public.bids_current' in the schema cache" } };
      if (c.table === "bids" && c.op === "select") return { data: [candidate("A-000")] };
      if (c.op === "update") return { data: [{ id: "A-000" }] };
      return { data: [] };
    });
    const s = await runExtract({ db, deps: deps(ok), log: (l) => lines.push(l) });
    expect(s).toMatchObject({ status: "ok", written: 1 });
    const fallback = calls.find((c) => c.table === "bids" && c.op === "select")!;
    expect(fallback.filters.some((f) => f[0] === "eq" && f[1] === "cancelled")).toBe(false);
    expect(lines.join("\n")).toContain("0004_feed_jobs_limits.sql");
  });

  it("starts notices only inside the time budget and at most `limit` per run", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => candidate(`N${i}-000`));
    const none = await runExtract({ ...normalDb(rows), deps: deps(ok), budgetMs: 0, log: () => undefined });
    expect(none).toMatchObject({ candidates: 10, processed: 0, deferred: 10, calls: 0 });
    expect(none.note).toContain("다음 실행으로 넘김");
    const capped = await runExtract({ ...normalDb(rows), deps: deps(ok), limit: 4, log: () => undefined });
    expect(capped).toMatchObject({ candidates: 4, processed: 4, calls: 4 });
  });

  it("fails fast without the admin settings", async () => {
    await expect(runExtract({ deps: deps(ok) })).rejects.toThrow(/SUPABASE_SECRET_KEY/);
  });
});

describe("attemptsOf", () => {
  it("counts only failures; an older failure without a count is one attempt", () => {
    expect(attemptsOf({ requirements_status: "api_only", extraction_meta: toJson({ attempts: 2 }) })).toBe(0);
    expect(attemptsOf({ requirements_status: "failed", extraction_meta: null })).toBe(1);
    expect(attemptsOf({ requirements_status: "failed", extraction_meta: toJson({ attempts: 2 }) })).toBe(2);
  });
});
