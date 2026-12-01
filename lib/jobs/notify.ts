import "server-only";
import { createHash } from "node:crypto";
import type { AdminClient } from "../supabase/admin";

// Discord alerts for the scheduled jobs (BIDPILOT_ALERT_WEBHOOK_URL, a
// Discord channel webhook; Secret, Production only).
//
// - A failed run (an error, or a result such as "평일인데 등록 공고가 0건")
//   posts one line. The same failure of the same job is posted once per
//   ALERT_REPEAT_HOURS, so a Claude outage does not post every 30 minutes.
// - The first scheduled run after each deploy posts a short "connected"
//   line, so a new or changed webhook can be checked without waiting for a
//   failure.
//
// Dedupe uses job_claims (0004): one row per (alert key, time bucket). Without
// the table every alert is sent. Nothing here ever throws or delays a job by
// more than ALERT_TIMEOUT_MS, and messages never contain secrets (job
// messages are written without them; see JobResult in schedule.ts).

export const ALERT_REPEAT_HOURS = 6;
const ALERT_TIMEOUT_MS = 5_000;
const DISCORD_LIMIT = 1_900;

/** The webhook URL when it is a Discord webhook over https, else null (never log the URL: it is a secret). */
export function alertWebhookUrl(env: { [key: string]: string | undefined } = process.env): string | null {
  const raw = env.BIDPILOT_ALERT_WEBHOOK_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const discordHost = /^(?:canary\.|ptb\.)?discord(?:app)?\.com$/.test(u.hostname);
    return u.protocol === "https:" && discordHost && u.pathname.startsWith("/api/webhooks/") ? u.toString() : null;
  } catch {
    return null;
  }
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

/** True the first time `key` is claimed (job_claims); also true when the claim cannot be checked. */
async function firstTime(db: AdminClient | null | undefined, key: string): Promise<boolean> {
  if (!db) return true;
  try {
    const { data, error } = await db
      .from("job_claims")
      .upsert({ job: "alert", execution_id: key }, { onConflict: "job,execution_id", ignoreDuplicates: true })
      .select("job");
    if (error) return true;
    return Boolean(data && data.length > 0);
  } catch {
    return true;
  }
}

const shortHash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** A failed run: posted once per job, failure text and ALERT_REPEAT_HOURS window. */
export async function alertJobFailure(job: string, message: string, deps: NotifyDeps = {}): Promise<boolean> {
  if (!alertWebhookUrl(deps.env)) return false;
  const now = (deps.now ?? Date.now)();
  // Numbers (counts, seconds, ids) change from run to run; the same kind of failure should match.
  const kind = message.replace(/\d+/g, "#").slice(0, 300);
  const bucket = Math.floor(now / (ALERT_REPEAT_HOURS * 3_600_000));
  if (!(await firstTime(deps.db, `${job}:${shortHash(kind)}:${bucket}`))) return false;
  const label = job === "collect" ? "공고 수집" : job === "extract" ? "첨부 분석" : job;
  return postAlert(
    `⚠️ **[입찰파일럿] ${label} 실패**\n${message}\n_같은 실패는 ${ALERT_REPEAT_HOURS}시간 동안 다시 알리지 않아요. 자세한 기록은 Supabase collection_runs 테이블에 있어요._`,
    deps,
  );
}

/** Once per deployment: confirms the webhook works and that schedules run on the new deploy. */
export async function announceDeployment(deps: NotifyDeps = {}): Promise<boolean> {
  if (!alertWebhookUrl(deps.env)) return false;
  const env = deps.env ?? process.env;
  const deployment = env.VERCEL_DEPLOYMENT_ID ?? env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local";
  if (!(await firstTime(deps.db, `hello:${deployment}`))) return false;
  const commit = env.VERCEL_GIT_COMMIT_SHA ? ` (${env.VERCEL_GIT_COMMIT_SHA.slice(0, 7)})` : "";
  return postAlert(`✅ **[입찰파일럿]** 새 배포${commit} 이후 첫 정기 작업이 실행됐어요. 실패 알림이 이 채널로 옵니다.`, deps);
}
