import { describe, expect, it } from "vitest";
import type { AdminClient } from "../supabase/admin";
import { toJson } from "../db/mappers";
import { describeExtract, runExtract } from "./job";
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
    for (const m of ["eq", "in", "gt", "gte", "order", "limit", "select", "single"]) {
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
    close_at: "2026-12-10T01:00:00Z",
    posted_at: "2026-11-29T00:00:00Z",
    updated_at: updated,
  };
}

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
  it("queries open pending/api_only notices, writes results conditionally and records the run", async () => {
    const rows = [candidate("A-000"), candidate("B-000"), candidate("C-000")];
    const { db, calls } = fakeDb((c) => {
      if (c.table === "collection_runs" && c.op === "select") return { data: [] };
      if (c.table === "collection_runs" && c.op === "insert") return { data: { id: 7 } };
      if (c.table === "bids" && c.op === "select") return { data: rows };
      if (c.table === "bids" && c.op === "update") {
        const id = c.filters.find((f) => f[0] === "eq" && f[1] === "id")?.[2];
        return { data: id === "B-000" ? [] : [{ id }] }; // B changed meanwhile
      }
      return {};
    });
    const s = await runExtract({ db, deps: deps(ok), now: new Date("2026-11-30T03:40:00Z"), log: () => undefined });
    expect(s).toMatchObject({ status: "ok", candidates: 3, processed: 3, written: 2, conflicts: 1, deferred: 0, calls: 3, byStatus: { extracted: 3 } });

    const query = calls.find((c) => c.table === "bids" && c.op === "select")!;
    expect(query.filters).toContainEqual(["in", "requirements_status", ["pending", "api_only"]]);
    expect(query.filters).toContainEqual(["gt", "close_at", "2026-11-30T03:40:00.000Z"]);
    expect(query.filters).toContainEqual(["order", "posted_at", { ascending: true, nullsFirst: false }]);
    expect(query.filters).toContainEqual(["limit", 12]);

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
      if (c.table === "bids" && c.op === "select") return { data: rows };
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
      if (c.table === "bids" && c.op === "select") return { data: [candidate("A-000")] };
      return { data: [] };
    });
    const s = await runExtract({ db, deps: deps(async () => ({ ok: false, model: "m", error: "Claude API 인증 실패(HTTP 401)", stopRun: true, fatal: true })), log: () => undefined });
    expect(s.status).toBe("error");
  });

  it("skips when another extract run is still running", async () => {
    const { db, calls } = fakeDb((c) => (c.table === "collection_runs" && c.op === "select" ? { data: [{ id: 3 }] } : {}));
    const s = await runExtract({ db, deps: deps(ok), log: () => undefined });
    expect(s.status).toBe("skipped");
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("fails fast without the admin settings", async () => {
    await expect(runExtract({ deps: deps(ok) })).rejects.toThrow(/SUPABASE_SECRET_KEY/);
  });
});
