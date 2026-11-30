// Run one collection by hand, outside Vercel.
//
//   npm run collect:once                      # last 48 h, writes to Supabase
//   npm run collect:once -- --dry-run         # fetch and normalize only (needs only the data.go.kr key)
//   npm run collect:once -- --hours 168       # backfill a week (split into API-sized windows)
//   npm run collect:once -- --no-prespecs
//
// Reads DATA_GO_KR_SERVICE_KEY, NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY
// from the shell, and fills any that are missing from .env.local / .env
// (e.g. after `vercel env pull .env.local`). Values are never printed.
// Calls runCollect directly, so CRON_SECRET is not needed, and runs without
// the scheduled route's time budget and deadline. It skips the recent-run
// check. With 0004 applied (one 'running' row per step), it skips (exit 0,
// "skipped") when another collect run is still in its 공고 steps; if the other
// run is already in 사전규격, it runs and skips only the 사전규격 step that is
// busy.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { redactSecret } from "../lib/g2b/envelope";

// lib/g2b imports "server-only", which only resolves outside React Server
// Components under the "react-server" export condition. Re-run once with it.
function ensureReactServerCondition(): boolean {
  const flags = [...process.execArgv, process.env.NODE_OPTIONS ?? ""].join(" ");
  if (/(--conditions[= ]|-C ?)react-server/.test(flags)) return true;
  const child = spawnSync(process.execPath, [...process.execArgv, "--conditions=react-server", ...process.argv.slice(1)], {
    stdio: "inherit",
    env: process.env,
  });
  process.exit(child.status ?? 1);
}

function loadEnvFiles(): string[] {
  const loaded: string[] = [];
  for (const name of [".env.local", ".env"]) {
    const path = resolve(process.cwd(), name);
    if (!existsSync(path)) continue;
    const parsed = parseEnv(readFileSync(path, "utf8"));
    for (const [k, v] of Object.entries(parsed)) {
      if (process.env[k] === undefined && typeof v === "string") process.env[k] = v;
    }
    loaded.push(name);
  }
  return loaded;
}

function parseArgs(argv: string[]) {
  const opts = { hours: 48, dryRun: false, includePrespecs: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--no-prespecs") opts.includePrespecs = false;
    else if (a === "--hours") opts.hours = Number(argv[++i]);
    else if (a.startsWith("--hours=")) opts.hours = Number(a.slice("--hours=".length));
    else if (a === "--help" || a === "-h") {
      console.log("usage: npm run collect:once -- [--dry-run] [--hours N] [--no-prespecs]");
      process.exit(0);
    } else {
      console.error(`unknown option: ${a}`);
      process.exit(2);
    }
  }
  if (!Number.isFinite(opts.hours) || opts.hours <= 0 || opts.hours > 24 * 31) {
    console.error("--hours must be between 1 and 744");
    process.exit(2);
  }
  return opts;
}

async function main() {
  ensureReactServerCondition();
  const files = loadEnvFiles();
  const opts = parseArgs(process.argv.slice(2));
  const present = (k: string) => (process.env[k] ? "set" : "missing");
  console.log(
    `[collect-once] env: DATA_GO_KR_SERVICE_KEY ${present("DATA_GO_KR_SERVICE_KEY")}, ` +
      `NEXT_PUBLIC_SUPABASE_URL ${present("NEXT_PUBLIC_SUPABASE_URL")}, SUPABASE_SECRET_KEY ${present("SUPABASE_SECRET_KEY")}` +
      (files.length ? ` (filled from ${files.join(", ")})` : ""),
  );

  const { runCollect, describeSummary } = await import("../lib/g2b/collect");
  const summary = await runCollect({
    now: new Date(),
    hours: opts.hours,
    dryRun: opts.dryRun,
    includePrespecs: opts.includePrespecs,
    force: true,
    budgetMs: Number.POSITIVE_INFINITY,
    deadlineMs: Number.POSITIVE_INFINITY,
    log: (line) => console.log(line),
  });
  console.log(JSON.stringify(summary, null, 2));
  console.log(`[collect-once] ${describeSummary(summary)}`);
  process.exit(summary.status === "error" || summary.status === "warning" ? 1 : 0);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[collect-once] failed: ${redactSecret(message, process.env.DATA_GO_KR_SERVICE_KEY ?? "")}`);
  process.exit(1);
});
