import { describe, expect, it, vi } from "vitest";
import type { AdminClient } from "../supabase/admin";
import { alertJobFailure, alertWebhookUrl, announceDeployment, postAlert, resetAlertMemory } from "./notify";
import { beforeEach } from "vitest";

const HOOK = "https://discord.com/api/webhooks/123/abc";
const env = { BIDPILOT_ALERT_WEBHOOK_URL: HOOK, VERCEL_DEPLOYMENT_ID: "dpl_1", VERCEL_GIT_COMMIT_SHA: "e9d371e9813b" };

function okFetch() {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(null, { status: 204 }));
}

/**
 * job_claims fake for the two calls claimAlert makes: an insert that keeps an
 * existing row, and an update that moves claimed_at only when it is older than
 * the cutoff. Both chains end in .select().abortSignal() and resolve { data, error }.
 */
function claimsDb() {
  const rows = new Map<string, string>(); // key -> claimed_at
  const done = (data: unknown[]) => ({ abortSignal: async () => ({ data, error: null }) });
  const db = {
    from: () => ({
      upsert: (row: { job: string; execution_id: string; claimed_at: string }) => ({
        select: () => {
          const key = `${row.job}/${row.execution_id}`;
          if (rows.has(key)) return done([]);
          rows.set(key, row.claimed_at);
          return done([{ job: row.job }]);
        },
      }),
      update: (patch: { claimed_at: string }) => {
        const where: { [k: string]: string } = {};
        const chain = {
          eq: (col: string, v: string) => ((where[col] = v), chain),
          lt: (_col: string, cutoff: string) => ({
            select: () => {
              const key = `${where.job}/${where.execution_id}`;
              const at = rows.get(key);
              if (at === undefined || !(at < cutoff)) return done([]);
              rows.set(key, patch.claimed_at);
              return done([{ job: where.job }]);
            },
          }),
        };
        return chain;
      },
    }),
  };
  return db as unknown as AdminClient;
}

/** A db whose job_claims table is missing (0004 not applied). */
function missingTableDb() {
  const fail = { abortSignal: async () => ({ data: null, error: { code: "PGRST205", message: "Could not find the table" } }) };
  return { from: () => ({ upsert: () => ({ select: () => fail }) }) } as unknown as AdminClient;
}

describe("alertWebhookUrl", () => {
  it("accepts Discord webhooks over https only", () => {
    expect(alertWebhookUrl({ BIDPILOT_ALERT_WEBHOOK_URL: HOOK })).toBe(HOOK);
    expect(alertWebhookUrl({ BIDPILOT_ALERT_WEBHOOK_URL: "https://discordapp.com/api/webhooks/1/x" })).not.toBeNull();
    expect(alertWebhookUrl({ BIDPILOT_ALERT_WEBHOOK_URL: "http://discord.com/api/webhooks/1/x" })).toBeNull();
    expect(alertWebhookUrl({ BIDPILOT_ALERT_WEBHOOK_URL: "https://evil.example/api/webhooks/1/x" })).toBeNull();
    expect(alertWebhookUrl({ BIDPILOT_ALERT_WEBHOOK_URL: "https://discord.com.evil.example/api/webhooks/1" })).toBeNull();
    expect(alertWebhookUrl({})).toBeNull();
    expect(alertWebhookUrl({ BIDPILOT_ALERT_WEBHOOK_URL: "https://discord.com/api/v10/webhooks/1/x" })).not.toBeNull();
  });
});

describe("postAlert", () => {
  it("posts Discord JSON without mentions, and is a no-op when not configured", async () => {
    const f = okFetch();
    expect(await postAlert("hello @everyone", { env, fetch: f as unknown as typeof fetch })).toBe(true);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(HOOK);
    expect(JSON.parse(String(init!.body))).toEqual({ content: "hello @everyone", allowed_mentions: { parse: [] } });
    const g = okFetch();
    expect(await postAlert("x", { env: {}, fetch: g as unknown as typeof fetch })).toBe(false);
    expect(g).not.toHaveBeenCalled();
  });

  it("never throws when Discord fails or is unreachable, and never logs the URL", async () => {
    const lines: string[] = [];
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await postAlert("x", { env, fetch: down as unknown as typeof fetch, log: (l) => lines.push(l) })).toBe(false);
    const bad = vi.fn(async () => new Response(null, { status: 404 }));
    expect(await postAlert("x", { env, fetch: bad as unknown as typeof fetch, log: (l) => lines.push(l) })).toBe(false);
    expect(lines.join(" ")).not.toContain("webhooks");
  });

  it("keeps a message under Discord's length limit", async () => {
    const f = okFetch();
    await postAlert("가".repeat(5000), { env, fetch: f as unknown as typeof fetch });
    expect(JSON.parse(String(f.mock.calls[0]![1]!.body)).content.length).toBeLessThanOrEqual(1901);
  });
});

beforeEach(() => resetAlertMemory());

describe("alertJobFailure", () => {
  it("posts a failure once per kind of failure per window, ignoring changing numbers", async () => {
    const f = okFetch();
    const db = claimsDb();
    const at = Date.UTC(2026, 11, 1, 3, 0, 0);
    const deps = { env, db, fetch: f as unknown as typeof fetch, now: () => at };
    expect(await alertJobFailure("collect", "공공데이터포털 응답 오류 30 (3회 재시도)", deps)).toBe(true);
    expect(await alertJobFailure("collect", "공공데이터포털 응답 오류 30 (4회 재시도)", deps)).toBe(false);
    // Another job, or another kind of failure, is posted.
    expect(await alertJobFailure("extract", "공공데이터포털 응답 오류 30 (3회 재시도)", deps)).toBe(true);
    expect(await alertJobFailure("collect", "평일인데 등록 공고가 0건", deps)).toBe(true);
    // A sliding window: 5 hours later it is still quiet, 6 hours after the post it posts again.
    expect(await alertJobFailure("collect", "공공데이터포털 응답 오류 30 (3회 재시도)", { ...deps, now: () => at + 5 * 3_600_000 })).toBe(false);
    expect(await alertJobFailure("collect", "공공데이터포털 응답 오류 30 (3회 재시도)", { ...deps, now: () => at + 6 * 3_600_000 + 1 })).toBe(true);
    expect(f).toHaveBeenCalledTimes(4);
    expect(String(f.mock.calls[0]![1]!.body)).toContain("공고 수집 실패");
  });

  it("still posts when the dedupe table cannot be used, but not again from the same instance", async () => {
    const f = okFetch();
    const deps = { env, db: missingTableDb(), fetch: f as unknown as typeof fetch, now: () => 1_000 };
    expect(await alertJobFailure("extract", "x", deps)).toBe(true);
    expect(await alertJobFailure("extract", "x", deps)).toBe(false);
    expect(await alertJobFailure("extract", "x", { ...deps, db: null })).toBe(false);
  });
});

describe("announceDeployment", () => {
  it("posts once per deployment", async () => {
    const f = okFetch();
    const db = claimsDb();
    const deps = { env, db, fetch: f as unknown as typeof fetch };
    expect(await announceDeployment(deps)).toBe(true);
    expect(await announceDeployment(deps)).toBe(false);
    expect(await announceDeployment({ ...deps, env: { ...env, VERCEL_DEPLOYMENT_ID: "dpl_2" } })).toBe(true);
    expect(String(f.mock.calls[0]![1]!.body)).toContain("e9d371e");
  });

  it("is skipped when the claim cannot be checked, so it never repeats on every run", async () => {
    const f = okFetch();
    expect(await announceDeployment({ env, db: null, fetch: f as unknown as typeof fetch })).toBe(false);
    expect(await announceDeployment({ env, db: missingTableDb(), fetch: f as unknown as typeof fetch })).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});
