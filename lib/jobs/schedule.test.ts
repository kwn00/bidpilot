import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminClient } from "../supabase/admin";
import { resetLogOnce } from "./pg";
import { safeEqual, scheduledJob, STALE_OCCURRENCE_MINUTES, type JobResult } from "./schedule";

const SECRET = "test-cron-secret-0123456789abcdef";
const SCHEDULED_AT = "2026-11-30T22:10:00.000Z";
/** The handler's clock: a few minutes into the 15-minute jitter window of SCHEDULED_AT. */
const DELIVERED = Date.parse(SCHEDULED_AT) + 4 * 60_000;

function dispatchHeaders(name: string, executionId = "exec-1", scheduledAt = SCHEDULED_AT): Record<string, string> {
  return {
    "ce-specversion": "1.0",
    "ce-type": "com.vercel.schedule.v1beta",
    "ce-source": "vercel-schedules",
    "ce-id": executionId,
    "ce-vssscheduledat": scheduledAt,
    "ce-vssscheduleid": "sch_1",
    "ce-vssschedulename": name,
    "ce-vssnamespace": "default",
    "ce-vssschedulesource": "static",
    "ce-vssexpression": "10 7,12,17,21 * * *",
  };
}

function request(headers: Record<string, string>): Request {
  return new Request("https://example.test/api/jobs/collect", { method: "POST", headers });
}

/** A job_claims stand-in: upsert(…, ignoreDuplicates).select() answers the inserted rows only. */
function claimsDb(opts: { error?: { code?: string; message: string } } = {}) {
  const rows = new Set<string>();
  const db = {
    from(table: string) {
      expect(table).toBe("job_claims");
      return {
        upsert(value: { job: string; execution_id: string }, options: unknown) {
          expect(options).toEqual({ onConflict: "job,execution_id", ignoreDuplicates: true });
          return {
            select: async () => {
              if (opts.error) return { data: null, error: opts.error };
              const key = `${value.job}/${value.execution_id}`;
              if (rows.has(key)) return { data: [], error: null };
              rows.add(key);
              return { data: [{ job: value.job }], error: null };
            },
          };
        },
      };
    },
  };
  return db as unknown as AdminClient;
}

function job(result: JobResult = { ok: true, message: "done" }, db: AdminClient | null = claimsDb(), now = DELIVERED) {
  const run = vi.fn(async () => result);
  const lines: string[] = [];
  const handler = scheduledJob("collect", "g2b-collect", run, { db: () => db, log: (l) => lines.push(l), now: () => now });
  return { handler, run, lines };
}

const authed = (name = "g2b-collect", id?: string, scheduledAt?: string) =>
  request({ ...dispatchHeaders(name, id, scheduledAt), authorization: `Bearer ${SECRET}` });

describe("scheduledJob", () => {
  const saved = process.env.CRON_SECRET;
  let errors: { mock: { calls: unknown[][] }; mockRestore: () => void };
  beforeEach(() => {
    process.env.CRON_SECRET = SECRET;
    resetLogOnce();
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
    errors.mockRestore();
  });

  it("fails closed with 503 when CRON_SECRET is not set, logging once", async () => {
    delete process.env.CRON_SECRET;
    const { handler, run } = job();
    expect((await handler(authed())).status).toBe(503);
    process.env.CRON_SECRET = "   ";
    expect((await handler(authed())).status).toBe(503);
    expect(run).not.toHaveBeenCalled();
    expect(errors.mock.calls.filter((c) => c[0] === "[jobs] CRON_SECRET is not set")).toHaveLength(1);
  });

  it("answers 401 without detail to a missing or wrong secret", async () => {
    const { handler, run } = job();
    for (const authorization of [undefined, `Bearer ${SECRET}x`, SECRET, `bearer ${SECRET}`, "Bearer "]) {
      const res = await handler(request({ ...dispatchHeaders("g2b-collect"), ...(authorization === undefined ? {} : { authorization }) }));
      expect(res.status).toBe(401);
      expect(await res.text()).toBe("");
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("checks the secret before the dispatch headers", async () => {
    const { handler } = job();
    expect((await handler(request({}))).status).toBe(401);
    expect((await handler(request({ authorization: `Bearer ${SECRET}` }))).status).toBe(400);
  });

  it("refuses another schedule's dispatch with 400", async () => {
    const { handler, run } = job();
    const res = await handler(authed("g2b-extract"));
    expect(res.status).toBe(400);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs once per execution id and answers 200 to a duplicate delivery without running", async () => {
    const { handler, run, lines } = job();
    expect((await handler(authed("g2b-collect", "exec-7"))).status).toBe(200);
    expect((await handler(authed("g2b-collect", "exec-7"))).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
    expect(lines.some((l) => l.includes("already claimed"))).toBe(true);
    expect((await handler(authed("g2b-collect", "exec-8"))).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("skips an occurrence delivered over 20 minutes late (a backlog after an outage) without claiming it", async () => {
    const claimed: string[] = [];
    const inner = claimsDb() as unknown as { from: (table: string) => unknown };
    const db = {
      from(table: string) {
        claimed.push(table);
        return inner.from(table);
      },
    } as unknown as AdminClient;
    const { handler, run, lines } = job(undefined, db, Date.parse(SCHEDULED_AT) + (STALE_OCCURRENCE_MINUTES + 5) * 60_000);
    const res = await handler(authed("g2b-collect", "backlog-1"));
    expect(res.status).toBe(200);
    expect(run).not.toHaveBeenCalled();
    expect(claimed).toEqual([]);
    expect(lines.join("\n")).toContain('skipped execution backlog-1 of "g2b-collect": scheduled for 2026-11-30T22:10:00.000Z, 25 minutes ago');
  });

  it("runs an occurrence within the jitter window, a manual invoke (scheduledAt = now) and one a little in the future", async () => {
    const late = job(undefined, claimsDb(), Date.parse(SCHEDULED_AT) + 16 * 60_000);
    expect((await late.handler(authed("g2b-collect", "jitter"))).status).toBe(200);
    expect(late.run).toHaveBeenCalledTimes(1);

    // A Run Schedule / `vercel schedules invoke` dispatch: assumed to carry the time of the invoke.
    const invokedAt = Date.parse("2026-12-01T05:33:12.345Z");
    const manual = job(undefined, claimsDb(), invokedAt + 2_000);
    expect((await manual.handler(authed("g2b-collect", "manual", new Date(invokedAt).toISOString()))).status).toBe(200);
    expect(manual.run).toHaveBeenCalledTimes(1);

    const skewed = job(undefined, claimsDb(), Date.parse(SCHEDULED_AT) - 60_000);
    expect((await skewed.handler(authed("g2b-collect", "early"))).status).toBe(200);
    expect(skewed.run).toHaveBeenCalledTimes(1);
  });

  it("runs without the claim when job_claims is missing (0004 not applied), logging once", async () => {
    const { handler, run, lines } = job(undefined, claimsDb({ error: { code: "PGRST205", message: "Could not find the table 'public.job_claims' in the schema cache" } }));
    expect((await handler(authed("g2b-collect", "a"))).status).toBe(200);
    expect((await handler(authed("g2b-collect", "a"))).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(2);
    expect(lines.filter((l) => l.includes("job_claims table not found"))).toHaveLength(1);
  });

  it("runs without the claim when there is no database client", async () => {
    const { handler, run } = job(undefined, null);
    expect((await handler(authed())).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("answers 500 when the job reports ok: false or throws", async () => {
    const failing = job({ ok: false, message: "warning: 평일인데 등록 공고가 0건" });
    const res = await failing.handler(authed());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "warning: 평일인데 등록 공고가 0건" });

    const throwing = scheduledJob("collect", "g2b-collect", async () => {
      throw new Error("boom");
    }, { db: () => null, log: () => {}, now: () => DELIVERED });
    expect((await throwing(authed())).status).toBe(500);
  });
});

describe("safeEqual", () => {
  it("compares strings of any length", () => {
    expect(safeEqual("Bearer abc", "Bearer abc")).toBe(true);
    expect(safeEqual("Bearer abc", "Bearer abcd")).toBe(false);
    expect(safeEqual("", "x")).toBe(false);
  });
});
