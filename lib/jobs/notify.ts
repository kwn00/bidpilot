import "server-only";
import { createHash } from "node:crypto";
import type { AdminClient } from "../supabase/admin";
import { logOnce } from "./pg";

// Discord alerts for the scheduled jobs (BIDPILOT_ALERT_WEBHOOK_URL, a
// Discord channel webhook; Secret, Production only).
//
// - A failed run (an error, a run cut off at the time limit, or a result such
//   as "평일인데 등록 공고가 0건") posts one line. The same kind of failure of
//   the same job is posted at most once per ALERT_REPEAT_HOURS (a sliding
//   window), so a long outage does not post every 30 minutes.
// - The first scheduled run of each deployment posts a short "connected" line,
//   so a new or changed webhook can be checked without waiting for a failure.
//
// Dedupe uses job_claims (0004): one row per alert key, whose claimed_at is
// moved forward when the alert is posted again. If the table cannot be read,
// failures fall back to a per-instance memory and the "connected" line is
// skipped. Nothing here throws, each database call is bounded by DB_TIMEOUT_MS
// and the Discord call by ALERT_TIMEOUT_MS, and messages never contain secrets
// (job messages are written without them; see JobResult in schedule.ts).

export const ALERT_REPEAT_HOURS = 6;
const ALERT_TIMEOUT_MS = 5_000;
const DB_TIMEOUT_MS = 2_000;
const DISCORD_LIMIT = 1_900;

/** The webhook URL when it is a Discord webhook over https, else null (never log the URL: it is a secret). */
export function alertWebhookUrl(env: { [key: string]: string | undefined } = process.env): string | null {
  const raw = env.BIDPILOT_ALERT_WEBHOOK_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const discordHost = /^(?:canary\.|ptb\.)?discord(?:app)?\.com$/.test(u.hostname);
    if (u.protocol === "https:" && discordHost && /^\/api\/(?:v\d+\/)?webhooks\//.test(u.pathname)) return u.toString();
  } catch {
    // fall through
  }
  logOnce("alert-url-invalid", "[alert] BIDPILOT_ALERT_WEBHOOK_URL is set but is not an https Discord webhook URL; alerts are off");
  return null;
}

export interface NotifyDeps {
  fetch?: typeof fetch;
  db?: AdminClient | null;
  now?: () => number;
  log?: (line: string) => void;
  env?: { [key: string]: string | undefined };
}

/** Posts `text` to the Discord webhook. Resolves false when not configured or not delivered; never throws. */
export async function postAlert(text: string, deps: NotifyDeps = {}): Promise<boolean> {
  const url = alertWebhookUrl(deps.env);
  if (!url) return false;
  const log = deps.log ?? ((line: string) => console.warn(line));
  const content = text.length > DISCORD_LIMIT ? `${text.slice(0, DISCORD_LIMIT)}…` : text;
  try {
    const res = await (deps.fetch ?? fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // allowed_mentions: never ping @everyone or roles from a job message.
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
    });
    if (!res.ok) log(`[alert] Discord answered HTTP ${res.status}`);
    return res.ok;
  } catch (err) {
    log(`[alert] Discord not reached (${err instanceof Error ? err.name : "error"})`);
    return false;
  }
}

type Claim = "post" | "skip" | "unchecked";

/**
 * Whether the alert `key` may be posted now. "post": first time, or the last
 * post was at least `windowMs` ago (claimed_at is moved to now). "skip": posted
 * within the window. "unchecked": job_claims could not be used.
 */
async function claimAlert(db: AdminClient | null | undefined, key: string, now: number, windowMs: number | null): Promise<Claim> {
  if (!db) return "unchecked";
  try {
    const inserted = await db
      .from("job_claims")
      .upsert({ job: "alert", execution_id: key, claimed_at: new Date(now).toISOString() }, { onConflict: "job,execution_id", ignoreDuplicates: true })
      .select("job")
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
    if (inserted.error) return "unchecked";
    if (inserted.data && inserted.data.length > 0) return "post";
    if (windowMs === null) return "skip";
    const moved = await db
      .from("job_claims")
      .update({ claimed_at: new Date(now).toISOString() })
      .eq("job", "alert")
      .eq("execution_id", key)
      .lt("claimed_at", new Date(now - windowMs).toISOString())
      .select("job")
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
    if (moved.error) return "unchecked";
    return moved.data && moved.data.length > 0 ? "post" : "skip";
  } catch {
    return "unchecked";
  }
}

/** Per-instance fallback when job_claims cannot be used: key → last post (ms). */
const postedHere = new Map<string, number>();

const shortHash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** A failed run: posted at most once per job and kind of failure per ALERT_REPEAT_HOURS. */
export async function alertJobFailure(job: string, message: string, deps: NotifyDeps = {}): Promise<boolean> {
  if (!alertWebhookUrl(deps.env)) return false;
  const now = (deps.now ?? Date.now)();
  const windowMs = ALERT_REPEAT_HOURS * 3_600_000;
  // Numbers (counts, seconds, ids) change from run to run; the same kind of failure should match.
  const kind = message.replace(/\d+/g, "#").slice(0, 300);
  const key = `${job}:${shortHash(kind)}`;
  const claim = await claimAlert(deps.db, key, now, windowMs);
  if (claim === "skip") return false;
  if (claim === "unchecked") {
    logOnce("alert-dedupe-unchecked", "[alert] job_claims unavailable; repeat alerts are limited per instance only");
    const last = postedHere.get(key);
    if (last !== undefined && now - last < windowMs) return false;
    postedHere.set(key, now);
  }
  const label = job === "collect" ? "공고 수집" : job === "extract" ? "첨부 분석" : job;
  return postAlert(
    `⚠️ **[입찰파일럿] ${label} 실패**\n${message}\n_같은 실패는 ${ALERT_REPEAT_HOURS}시간 안에 다시 알리지 않아요. 자세한 기록은 Supabase collection_runs 테이블에 있어요._`,
    deps,
  );
}

/** Once per deployment: confirms the webhook works and that schedules run on this deploy. */
export async function announceDeployment(deps: NotifyDeps = {}): Promise<boolean> {
  if (!alertWebhookUrl(deps.env)) return false;
  const env = deps.env ?? process.env;
  const deployment = env.VERCEL_DEPLOYMENT_ID ?? env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local";
  // Posted only when the claim is certain: without job_claims it would repeat on every run.
  if ((await claimAlert(deps.db, `hello:${deployment}`, (deps.now ?? Date.now)(), null)) !== "post") return false;
  const commit = env.VERCEL_GIT_COMMIT_SHA ? ` (배포 ${env.VERCEL_GIT_COMMIT_SHA.slice(0, 7)})` : "";
  return postAlert(`✅ **[입찰파일럿]** 정기 작업이 실행 중이고 실패 알림이 이 채널로 연결되어 있어요${commit}.`, deps);
}

/** For tests: forget the per-instance fallback memory. */
export function resetAlertMemory(): void {
  postedHere.clear();
}
