import { describe, expect, it } from "vitest";
import type { AdminClient } from "../supabase/admin";
import { toJson } from "../db/mappers";
import {
  attemptsOf,
  describeExtract,
  FREE_TRANSIENT_FAILURES,
  isCandidate,
  isReextractCandidate,
  MAX_ATTEMPTS,
  nextRetryAt,
  REEXTRACT_TRIES,
  reextractTriesOf,
  runExtract,
  transientOf,
} from "./job";
import { EXTRACTION_VERSION } from "./prompt";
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

function fakeDb(respond: (c: Call) => { data?: unknown; error?: { message: string; code?: string } | null }) {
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
  download: async () => ({ ok: false as const, status: "failed" as const, error: "HTTP 404" }),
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

const deps = (claude: (text: string) => Promise<ClaudeExtraction>) => ({
  download: async () => ({ ok: true as const, bytes: new Uint8Array([1]), contentType: null, filename: null, finalUrl: "u" }),
  parse: async () => ({ ok: true as const, kind: "hwp" as const, text: TEXT, chars: TEXT.length, cut: false }),
  claude,
  model: "claude-haiku-5-5",
});

const ok = async (): Promise<ClaudeExtraction> => ({ ok: true, value: answer, model: "claude-haiku-5-5", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, stopReason: "end_turn" });

type Meta = { attempts?: number; transient?: number; next_retry_at?: string; last_error?: string; gave_up?: boolean };

/**
 * A database that keeps the rows: the queue query answers every stored row (the client-side
 * isCandidate check does the filtering) and a conditional write updates the row.
 */
function statefulDb(rows: CandidateRow[]) {
  const byId = new Map(rows.map((r) => [r.id, { ...r }]));
  let runId = 0;
  const { db } = fakeDb((c) => {
    if (c.table === "collection_runs" && c.op === "insert") return { data: { id: ++runId } };
    if (c.table === "collection_runs") return { data: [] };
    if (c.table === "bids_current" && c.op === "select") return { data: [...byId.values()].map((r) => ({ ...r })) };
    if (c.table === "bids" && c.op === "update") {
      const id = c.filters.find((f) => f[0] === "eq" && f[1] === "id")?.[2] as string;
      Object.assign(byId.get(id)!, c.payload);
      return { data: [{ id }] };
    }
    return {};
  });
  return { db, row: (id: string) => byId.get(id)!, meta: (id: string) => (byId.get(id)!.extraction_meta ?? {}) as Meta };
}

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
    // Only notices the collector kept as SW are worth a paid extraction.
    expect(query.filters).toContainEqual(["eq", "is_sw", true]);
    expect(query.filters).toContainEqual(["in", "requirements_status", ["pending", "api_only", "failed"]]);
    expect(query.filters).toContainEqual(["or", "requirements_status.neq.failed,extraction_meta->>attempts.is.null,extraction_meta->>attempts.in.(0,1,2)"]);
    // … and only failed rows whose backoff is over (both .or() filters apply).
    expect(query.filters).toContainEqual(["or", "requirements_status.neq.failed,extraction_meta->>next_retry_at.is.null,extraction_meta->>next_retry_at.lt.2026-11-30T03:40:00.000Z"]);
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

  it("counts failed attempts, backs off 1 h then 4 h, and gives up after the third", async () => {
    const first = candidate("A-000");
    const second = { ...candidate("B-000"), requirements_status: "failed" as const, extraction_meta: toJson({ attempts: 1, error: "HTTP 404" }) };
    const third = { ...candidate("C-000"), requirements_status: "failed" as const, extraction_meta: toJson({ attempts: 2, error: "HTTP 404" }) };
    const { db, calls } = normalDb([first, second, third]);
    const now = new Date("2026-11-30T03:40:00Z");
    const s = await runExtract({ db, deps: notReadable, now, log: () => undefined });
    expect(s).toMatchObject({ processed: 3, written: 3, gaveUp: 1, transient: 0, byStatus: { failed: 3 }, calls: 0 });
    const meta = (id: string) => (calls.find((c) => c.table === "bids" && c.op === "update" && c.filters.some((f) => f[2] === id))!.payload as { extraction_meta: Meta }).extraction_meta;
    expect(meta("A-000")).toMatchObject({ attempts: 1, last_error: "첨부 문서를 읽지 못함", next_retry_at: "2026-11-30T04:40:00.000Z" });
    expect(meta("A-000").gave_up).toBeUndefined();
    expect(meta("A-000").transient).toBeUndefined();
    expect(meta("B-000")).toMatchObject({ attempts: 2, next_retry_at: "2026-11-30T07:40:00.000Z" });
    expect(meta("C-000")).toMatchObject({ attempts: 3, gave_up: true });
    expect(meta("C-000").next_retry_at).toBeUndefined();
    expect(describeExtract(s)).toContain("gave up 1");
  });

  it("does not give up on notices during a file-server outage: three runs 30 minutes apart with HTTP 503", async () => {
    const store = statefulDb([candidate("A-000")]);
    const outage = { ...notReadable, download: async () => ({ ok: false as const, status: "failed" as const, error: "HTTP 503", transient: true }) };
    const t0 = Date.parse("2026-11-30T01:00:00Z");
    const results: { candidates: number; meta: Meta }[] = [];
    for (const minutes of [0, 30, 61, 91]) {
      const now = new Date(t0 + minutes * 60_000);
      const s = await runExtract({ db: store.db, deps: { ...outage, now: () => now }, now, log: () => undefined });
      results.push({ candidates: s.candidates, meta: store.meta("A-000") });
    }
    // Run 1 fails transiently (no attempt used, retry after 1 h); run 2 is inside the backoff;
    // run 3 is past it (second transient failure, retry after 4 h); run 4 waits again.
    expect(results.map((r) => r.candidates)).toEqual([1, 0, 1, 0]);
    const last = results[3].meta;
    expect(last).toMatchObject({ attempts: 0, transient: 2, last_error: "첨부 파일 서버의 일시 오류로 내려받지 못함", next_retry_at: "2026-11-30T06:01:00.000Z" });
    expect(last.gave_up).toBeUndefined();
    expect(store.row("A-000").requirements_status).toBe("failed");
  });

  it("a notice that always times out does not stop the run, and stops after a bounded number of tries", async () => {
    const store = statefulDb([candidate("A-000", "2026-11-30T00:00:00+00:00"), candidate("B-000")]);
    const timeout: ClaudeExtraction = { ok: false, model: "m", error: "Claude API 응답 시간 초과", stopRun: false, transient: true };
    const claude = async (text: string): Promise<ClaudeExtraction> => (text.includes("A-000") ? timeout : ok());
    let now = new Date("2026-11-30T01:00:00Z");
    const first = await runExtract({ db: store.db, deps: deps(claude), now, log: () => undefined });
    // B is extracted in the same run as A's timeout.
    expect(first).toMatchObject({ processed: 2, transient: 1, byStatus: { extracted: 1, failed: 1 }, deferred: 0 });
    expect(first.note).toBeNull();
    expect(store.row("B-000").requirements_status).toBe("extracted");

    let tries = 1;
    for (let run = 0; run < 20; run++) {
      const retryAt = store.meta("A-000").next_retry_at;
      if (!retryAt) break;
      now = new Date(Date.parse(retryAt) + 60_000);
      const s = await runExtract({ db: store.db, deps: deps(claude), now, log: () => undefined });
      tries += s.processed;
    }
    // FREE_TRANSIENT_FAILURES tries use no attempt; then MAX_ATTEMPTS more, and it gives up.
    expect(tries).toBe(FREE_TRANSIENT_FAILURES + MAX_ATTEMPTS);
    expect(store.meta("A-000")).toMatchObject({ attempts: MAX_ATTEMPTS, transient: FREE_TRANSIENT_FAILURES + MAX_ATTEMPTS, gave_up: true });
  });

  it("stops starting notices after three transient failures in a row (an outage, not one notice)", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => candidate(`N${i}-000`));
    const outage = { ...notReadable, download: async () => ({ ok: false as const, status: "failed" as const, error: "시간 초과(20초)", transient: true }) };
    const s = await runExtract({ ...normalDb(rows), deps: outage, log: () => undefined });
    expect(s.transient).toBe(s.processed);
    expect(s.processed).toBeGreaterThanOrEqual(3);
    expect(s.processed).toBeLessThanOrEqual(5); // three, plus at most the two other workers' notices in flight
    expect(s.deferred).toBe(8 - s.processed);
    expect(s.note).toContain("일시 오류가 3건 연속");
  });

  it("does not stop for error pages received instead of the file (the server answered); they still back off", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => candidate(`N${i}-000`));
    const store = statefulDb(rows);
    const pages = { ...deps(ok), parse: async () => ({ ok: false as const, status: "failed" as const, error: "파일 대신 웹 페이지를 받음(오류 또는 로그인 페이지)", transient: true }) };
    const now = new Date("2026-11-30T01:00:00Z");
    const s = await runExtract({ db: store.db, deps: { ...pages, now: () => now }, now, log: () => undefined });
    expect(s).toMatchObject({ processed: 8, transient: 8, deferred: 0, calls: 0, byStatus: { failed: 8 } });
    expect(s.note).toBeNull();
    for (const r of rows) expect(store.meta(r.id)).toMatchObject({ attempts: 0, transient: 1, next_retry_at: "2026-11-30T02:00:00.000Z" });
  });

  it("skips cleanly when another run inserted its running row first (23505 from 0004's unique index)", async () => {
    const lines: string[] = [];
    const { db, calls } = fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "insert") return { error: { code: "23505", message: 'duplicate key value violates unique constraint "collection_runs_one_running_idx"' } };
      if (c.table === "collection_runs" && c.op === "select") return { data: [] };
      return {};
    });
    const s = await runExtract({ db, deps: deps(ok), log: (l) => lines.push(l) });
    expect(s).toMatchObject({ status: "skipped", candidates: 0, calls: 0, note: "다른 추출 작업이 실행 중이라 건너뜀" });
    expect(calls.some((c) => c.table === "bids_current")).toBe(false);
    // Only the stale-row cleanup touched collection_runs; no run row of its own was closed.
    expect(calls.filter((c) => c.table === "collection_runs" && c.op === "update").map((c) => (c.payload as { error?: string }).error)).toEqual(["시간 초과로 중단됨"]);
    expect(lines.join("\n")).toContain("extract skipped: 다른 추출 작업이 실행 중이라 건너뜀");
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
    const s = await runExtract({ db, deps: deps(ok), now: new Date("2026-11-30T03:40:00Z"), log: (l) => lines.push(l) });
    expect(s).toMatchObject({ status: "ok", written: 1 });
    const fallback = calls.find((c) => c.table === "bids" && c.op === "select")!;
    expect(fallback.filters.some((f) => f[0] === "eq" && f[1] === "cancelled")).toBe(false);
    expect(fallback.filters).toContainEqual(["eq", "is_sw", true]);
    // The same retry filters as on bids_current: attempts left, and past the backoff.
    expect(fallback.filters).toContainEqual(["or", "requirements_status.neq.failed,extraction_meta->>attempts.is.null,extraction_meta->>attempts.in.(0,1,2)"]);
    expect(fallback.filters).toContainEqual(["or", "requirements_status.neq.failed,extraction_meta->>next_retry_at.is.null,extraction_meta->>next_retry_at.lt.2026-11-30T03:40:00.000Z"]);
    expect(lines.join("\n")).toContain("0004_feed_jobs_limits.sql");
  });

  it("reads without the or() filters when PostgREST rejects them, and filters in code", async () => {
    const lines: string[] = [];
    const waiting = {
      ...candidate("B-000"),
      requirements_status: "failed" as const,
      extraction_meta: toJson({ attempts: 1, next_retry_at: "2026-11-30T05:00:00.000Z" }),
    };
    const exhausted = { ...candidate("C-000"), requirements_status: "failed" as const, extraction_meta: toJson({ attempts: MAX_ATTEMPTS }) };
    const { db, calls } = fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 1 } };
      if (c.table === "bids_current" && c.op === "select") {
        if (c.filters.some((f) => f[0] === "or")) return { error: { code: "PGRST100", message: '"failed to parse logic tree"' } };
        return { data: [candidate("A-000"), waiting, exhausted] };
      }
      if (c.op === "update") return { data: [{ id: "A-000" }] };
      return { data: [] };
    });
    const s = await runExtract({ db, deps: deps(ok), now: new Date("2026-11-30T03:40:00Z"), log: (l) => lines.push(l) });
    // Only A is due: B waits out its backoff, C has no attempts left.
    expect(s).toMatchObject({ status: "ok", candidates: 1, written: 1 });
    // The queue reads (the re-extraction read, refused the same way, is skipped).
    const reads = calls.filter((c) => c.table === "bids_current" && c.op === "select" && c.filters.some((f) => f[0] === "in"));
    expect(reads).toHaveLength(2);
    const plain = reads[1]!;
    expect(plain.filters.some((f) => f[0] === "or")).toBe(false);
    const limit = plain.filters.find((f) => f[0] === "limit");
    expect(Number(limit?.[1])).toBeGreaterThan(Number(reads[0]!.filters.find((f) => f[0] === "limit")?.[1]));
    expect(lines.join("\n")).toContain("PGRST100");
  });

  it("still fails the run on a database error that is not a filter parse error", async () => {
    const { db } = fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 1 } };
      if (c.table === "bids_current" && c.op === "select") return { error: { code: "57014", message: "canceling statement due to statement timeout" } };
      return { data: [] };
    });
    const s = await runExtract({ db, deps: deps(ok), now: new Date("2026-11-30T03:40:00Z"), log: () => undefined });
    expect(s.status).toBe("error");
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

describe("re-extraction of results from an earlier prompt version", () => {
  const now = new Date("2026-11-30T03:40:00Z");
  const EARLIER = [{ id: "x-manual", title: "부정당업자 제재", rule: { type: "manual", reason: "확인" }, source: { kind: "attachment", label: "a", quote: "b" } }];
  const extracted = (id: string, meta: object | null = { model: "m", attempts: 1 }): CandidateRow => ({
    ...candidate(id),
    requirements_status: "extracted",
    requirements: toJson(EARLIER),
    extraction_meta: meta === null ? null : toJson(meta),
  });

  /** bids_current answers the queue read with `fresh` and the re-extraction read with `old`. */
  const twoQueues = (fresh: CandidateRow[], old: CandidateRow[]) =>
    fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 1 } };
      if (c.table === "bids_current" && c.op === "select") {
        return { data: c.filters.some((f) => f[0] === "eq" && f[1] === "requirements_status" && f[2] === "extracted") ? old : fresh };
      }
      if (c.table === "bids" && c.op === "update") return { data: [{ id: c.filters.find((f) => f[0] === "eq" && f[1] === "id")?.[2] }] };
      return { data: [] };
    });

  it("fills the room after the new notices with results older than the current version", async () => {
    const { db, calls } = twoQueues([candidate("A-000")], [extracted("B-000"), extracted("C-000", { v: EXTRACTION_VERSION })]);
    const s = await runExtract({ db, deps: deps(ok), now, log: () => undefined });
    // C already has the current version (the query filters it too; the client check guards).
    expect(s).toMatchObject({ candidates: 2, processed: 2, written: 2, reextract: { candidates: 1, updated: 1, kept: 0 } });
    const query = calls.find((c) => c.table === "bids_current" && c.filters.some((f) => f[0] === "eq" && f[2] === "extracted"))!;
    expect(query.filters).toContainEqual(["or", `extraction_meta->>v.is.null,extraction_meta->>v.neq.${EXTRACTION_VERSION}`]);
    expect(query.filters).toContainEqual(["eq", "cancelled", false]);
    expect(query.filters).toContainEqual(["gte", "close_at", "2026-11-30T05:40:00.000Z"]);
    expect(query.filters).toContainEqual(["limit", 39]);
    const write = calls.find((c) => c.op === "update" && c.filters.some((f) => f[2] === "B-000"))!;
    expect(write.payload).toMatchObject({ requirements_status: "extracted", extraction_meta: { v: EXTRACTION_VERSION } });
    expect(describeExtract(s)).toContain("re-extract 1 queued (1 updated, 0 kept the earlier result)");
  });

  it("does not look for re-extraction when the new notices fill the run", async () => {
    const { db, calls } = twoQueues([candidate("A-000"), candidate("B-000")], [extracted("C-000")]);
    const s = await runExtract({ db, deps: deps(ok), now, limit: 2, log: () => undefined });
    expect(s.reextract.candidates).toBe(0);
    expect(calls.some((c) => c.filters.some((f) => f[0] === "eq" && f[2] === "extracted"))).toBe(false);
  });

  it("a failed re-extraction keeps the earlier result and records the version", async () => {
    const { db, calls } = twoQueues([], [extracted("B-000")]);
    const s = await runExtract({ db, deps: notReadable, now, log: () => undefined });
    expect(s).toMatchObject({ processed: 1, written: 1, byStatus: { failed: 0 }, reextract: { candidates: 1, updated: 0, kept: 1 } });
    const write = calls.find((c) => c.op === "update" && c.table === "bids")!;
    // Only the meta changes: status, requirements and updated_at stay.
    expect(Object.keys(write.payload as object)).toEqual(["extraction_meta"]);
    expect(write.payload).toEqual({
      extraction_meta: {
        model: "m",
        attempts: 1,
        upgrade_error: "첨부 문서를 읽지 못함",
        upgrade_v: EXTRACTION_VERSION,
        upgrade_tries: 1,
        v: EXTRACTION_VERSION,
      },
    });
    expect(write.filters).toContainEqual(["eq", "updated_at", "2026-11-30T01:10:00+00:00"]);
  });

  type UpgradeMeta = { v?: number; upgrade_v?: number; upgrade_tries: number; upgrade_retry_at?: string };
  const timeout = { ...notReadable, download: async () => ({ ok: false as const, status: "failed" as const, error: "시간 초과", transient: true }) };
  const metaWritten = (calls: { op: string; table: string; payload?: unknown }[]) =>
    (calls.find((c) => c.op === "update" && c.table === "bids")!.payload as { extraction_meta: UpgradeMeta }).extraction_meta;

  it("a transient failure is tried again after a backoff before the version is recorded", async () => {
    const first = twoQueues([], [extracted("B-000", null)]);
    const s1 = await runExtract({ db: first.db, deps: timeout, now, log: () => undefined });
    // Kept re-extractions stay out of byStatus and transient, so the summary adds up.
    expect(s1).toMatchObject({ transient: 0, byStatus: { failed: 0 }, reextract: { kept: 1 } });
    const meta1 = metaWritten(first.calls);
    expect(meta1).toMatchObject({ upgrade_v: EXTRACTION_VERSION, upgrade_tries: 1, upgrade_retry_at: "2026-11-30T04:40:00.000Z" });
    expect(meta1.v).toBeUndefined();

    // Waiting out the backoff: the query and the client check both leave it.
    const minClose = "2026-11-30T05:40:00.000Z";
    const waiting = extracted("B-000", meta1);
    expect(isReextractCandidate(waiting, minClose, new Date("2026-11-30T04:10:00Z"))).toBe(false);
    expect(isReextractCandidate(waiting, minClose, new Date("2026-11-30T04:41:00Z"))).toBe(true);
    const query = first.calls.find((c) => c.table === "bids_current" && c.filters.some((f) => f[0] === "eq" && f[2] === "extracted"))!;
    expect(query.filters).toContainEqual(["or", "extraction_meta->>upgrade_retry_at.is.null,extraction_meta->>upgrade_retry_at.lt.2026-11-30T03:40:00.000Z"]);

    const later = new Date("2026-11-30T04:41:00Z");
    const second = twoQueues([], [waiting]);
    await runExtract({ db: second.db, deps: timeout, now: later, log: () => undefined });
    const meta2 = metaWritten(second.calls);
    expect(meta2).toMatchObject({ upgrade_tries: 2, upgrade_retry_at: "2026-11-30T08:41:00.000Z" });
    expect(meta2.v).toBeUndefined();

    const third = twoQueues([], [extracted("B-000", meta2)]);
    await runExtract({ db: third.db, deps: timeout, now: new Date("2026-11-30T08:42:00Z"), log: () => undefined });
    const meta3 = metaWritten(third.calls);
    expect(meta3).toMatchObject({ upgrade_tries: REEXTRACT_TRIES, v: EXTRACTION_VERSION });
    expect(meta3.upgrade_retry_at).toBeUndefined();
  });

  it("counts re-extraction tries per version: tries made for an earlier version start over", async () => {
    const stale = extracted("B-000", { v: EXTRACTION_VERSION - 1, upgrade_v: EXTRACTION_VERSION - 1, upgrade_tries: REEXTRACT_TRIES });
    expect(reextractTriesOf(stale)).toBe(0);
    const run = twoQueues([], [stale]);
    await runExtract({ db: run.db, deps: timeout, now, log: () => undefined });
    expect(metaWritten(run.calls)).toMatchObject({ upgrade_v: EXTRACTION_VERSION, upgrade_tries: 1, v: EXTRACTION_VERSION - 1 });
  });

  it("goes on without re-extraction when it cannot be read", async () => {
    const { db } = fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 1 } };
      if (c.table === "bids_current" && c.op === "select") {
        if (c.filters.some((f) => f[0] === "eq" && f[2] === "extracted")) return { error: { code: "57014", message: "statement timeout" } };
        return { data: [candidate("A-000")] };
      }
      if (c.op === "update") return { data: [{ id: "A-000" }] };
      return { data: [] };
    });
    const s = await runExtract({ db, deps: deps(ok), now, log: () => undefined });
    expect(s).toMatchObject({ status: "ok", written: 1, reextract: { candidates: 0 } });
  });

  it("isReextractCandidate: extracted, older version, open, not cancelled", () => {
    const minClose = "2026-11-30T05:40:00.000Z";
    expect(isReextractCandidate(extracted("A-000", null), minClose, now)).toBe(true);
    expect(isReextractCandidate(extracted("A-000", { v: 1 }), minClose, now)).toBe(true);
    expect(isReextractCandidate(extracted("A-000", { v: EXTRACTION_VERSION }), minClose, now)).toBe(false);
    expect(isReextractCandidate({ ...extracted("A-000"), notice_kind: "취소공고" }, minClose, now)).toBe(false);
    expect(isReextractCandidate({ ...extracted("A-000"), close_at: "2026-11-30T05:00:00Z" }, minClose, now)).toBe(false);
    expect(isReextractCandidate({ ...extracted("A-000"), requirements_status: "failed" }, minClose, now)).toBe(false);
  });
});

describe("attemptsOf / transientOf", () => {
  it("counts only failures; an older failure without a count is one attempt", () => {
    expect(attemptsOf({ requirements_status: "api_only", extraction_meta: toJson({ attempts: 2 }) })).toBe(0);
    expect(attemptsOf({ requirements_status: "failed", extraction_meta: null })).toBe(1);
    expect(attemptsOf({ requirements_status: "failed", extraction_meta: toJson({ attempts: 2 }) })).toBe(2);
    // Transient failures only: no attempt used yet.
    expect(attemptsOf({ requirements_status: "failed", extraction_meta: toJson({ attempts: 0, transient: 2 }) })).toBe(0);
    expect(transientOf({ requirements_status: "failed", extraction_meta: toJson({ attempts: 0, transient: 2 }) })).toBe(2);
    // The collector's reset to api_only restarts the counts.
    expect(transientOf({ requirements_status: "api_only", extraction_meta: toJson({ transient: 2 }) })).toBe(0);
  });
});

describe("retry backoff", () => {
  const now = new Date("2026-11-30T01:00:00Z");
  it("waits 1 h, 4 h, then 12 h, but leaves one more chance before the notice leaves the queue", () => {
    const far = "2026-12-20T01:00:00Z";
    expect([1, 2, 3, 6].map((n) => nextRetryAt(n, now, far))).toEqual([
      "2026-11-30T02:00:00.000Z",
      "2026-11-30T05:00:00.000Z",
      "2026-11-30T13:00:00.000Z",
      "2026-11-30T13:00:00.000Z",
    ]);
    // Closing in 5 h: drops out of the queue at 3 h (MIN_LEAD_HOURS), so the retry is due by 2 h 30 m.
    expect(nextRetryAt(2, now, "2026-11-30T06:00:00Z")).toBe("2026-11-30T03:30:00.000Z");
    // Closing in 2 h 10 m: retry at once (the next run).
    expect(nextRetryAt(1, now, "2026-11-30T03:10:00Z")).toBe(now.toISOString());
  });

  it("is mirrored by isCandidate", () => {
    const minClose = "2026-11-30T03:00:00.000Z";
    const failed = (next: string) => ({ ...candidate("A-000"), requirements_status: "failed" as const, extraction_meta: toJson({ attempts: 1, next_retry_at: next }) });
    expect(isCandidate(failed("2026-11-30T01:30:00.000Z"), minClose, now)).toBe(false);
    expect(isCandidate(failed("2026-11-30T00:59:00.000Z"), minClose, now)).toBe(true);
    // A stale next_retry_at on a row the collector reset to api_only does not hold it back.
    expect(isCandidate({ ...failed("2026-11-30T05:00:00.000Z"), requirements_status: "api_only" }, minClose, now)).toBe(true);
  });
});
