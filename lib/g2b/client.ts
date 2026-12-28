import "server-only";

// HTTP client for 공공데이터포털 조달청 OpenAPI.
//
// - Every response is checked through parseEnvelope (header.resultCode):
//   03 → empty list, 07/22/30… → typed errors (envelope.ts).
// - Timeout per request; 2 retries on network errors, timeouts, HTTP 5xx
//   and transient result codes, with exponential backoff.
// - Requests start at least REQUEST_INTERVAL_MS apart, whatever the operation
//   or the caller's concurrency, so a batch of per-notice lookups never goes
//   out as one burst (spec.ts says what the burst of 2026-12-28 met).
// - Rate limited (HTTP 429, code 23): every request waits for a shared pause
//   (THROTTLE_PAUSES_MS, longer each time, or the server's Retry-After), then
//   goes on at the same pace. Requests of one burst share one pause. When the
//   last pause did not help either, the error is thrown, and further requests
//   fail on their first 429 until one succeeds: callers stop their lookups.
// - Pages until totalCount at the largest page size the API accepts: when
//   an operation answers 07 (입력범위값 초과) at PAGE_SIZE, page 1 is retried
//   at SAFE_PAGE_SIZE and, if that works, the operation keeps the smaller
//   size for the rest of the process. If the smaller size gets 07 too, the
//   window (not the size) was rejected: the error is thrown and the size is
//   left alone. Other operations are not affected.
// - An optional deadline (ListOptions.deadline, epoch ms) bounds every
//   request and retry: no request starts after it, a request in flight is
//   aborted at it, and a retry whose backoff would end after it is not made.
// - Tries each address of a service in order (spec.ts ServiceSpec) and keeps
//   the one that answers.
// - The service key never reaches a log line or an error message: URLs are
//   redacted and messages pass through redactSecret.

import { PAGE_SIZE, REQUEST_INTERVAL_MS, SAFE_PAGE_SIZE, THROTTLE_PAUSES_MS, type ServiceSpec, type ServiceVariant } from "./spec";
import { G2bDeadlineError, G2bError, G2bKeyError, parseEnvelope, redactSecret, redactUrl, type G2bItem } from "./envelope";

export type QueryParams = { [key: string]: string | number | undefined };

export interface G2bClientOptions {
  /** 공공데이터포털 Decoding key. An Encoding key (with %xx) is decoded once. */
  serviceKey: string;
  fetch?: typeof fetch;
  /** Per request, including reading the body. Default 25 s. */
  timeoutMs?: number;
  /** Retries after the first attempt. Default 2. */
  retries?: number;
  /** Least time between two request starts. Default REQUEST_INTERVAL_MS. */
  intervalMs?: number;
  /** Pauses after a rate limit answer, one per episode in a row. Default THROTTLE_PAUSES_MS. */
  throttlePausesMs?: readonly number[];
  /** Base backoff in ms (doubled per retry, plus jitter). Default 600. */
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** The clock (epoch ms). Injected for tests, together with `sleep`. */
  now?: () => number;
  pageSize?: number;
  /** Hard cap on pages per list call (keeps a run inside its time and traffic budget). Default 40. */
  maxPages?: number;
  /** Parallel page requests within one list call. Default 3. */
  concurrency?: number;
  log?: (line: string) => void;
}

export interface ListResult {
  items: G2bItem[];
  totalCount: number;
  /** Pages actually fetched. */
  pages: number;
  /** True when maxPages stopped paging early or the API returned fewer rows than it reported. */
  truncated: boolean;
  /** ServiceVariant.id that answered. */
  variant: string;
}

export interface ListOptions {
  /** Overrides the client's maxPages for this call. */
  maxPages?: number;
  /** Epoch ms after which no request is sent (and one in flight is aborted). */
  deadline?: number;
}

export interface G2bClient {
  list(service: ServiceSpec, operation: string, params: QueryParams, options?: ListOptions): Promise<ListResult>;
  /** The variant id a service resolved to in this process, if any call succeeded. */
  variantOf(service: ServiceSpec): string | null;
  /** HTTP requests sent so far (all attempts), total and per operation. */
  stats(): { requests: number; byOperation: { [operation: string]: number } };
}

/** The longest Retry-After that is honoured; a longer one would outlast the run. */
const MAX_RETRY_AFTER_MS = 60_000;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The key as the API expects it before URL encoding: decode once if it arrived pre-encoded. */
export function normalizeServiceKey(key: string): string {
  const k = key.trim();
  if (!/%[0-9A-Fa-f]{2}/.test(k)) return k;
  try {
    return decodeURIComponent(k);
  } catch {
    return k;
  }
}

/** Variant fallback triggers: the address does not exist (12, 404), or the key is not registered or approved for it (30, 20). */
function shouldTryNextVariant(err: unknown): boolean {
  return err instanceof G2bError && (err.kind === "noService" || (err.kind === "key" && (err.code === "30" || err.code === "20")));
}

export function createG2bClient(options: G2bClientOptions): G2bClient {
  const serviceKey = normalizeServiceKey(options.serviceKey);
  if (!serviceKey) throw new G2bError("key", "DATA_GO_KR_SERVICE_KEY가 설정되지 않았습니다", { code: "" });
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const retries = options.retries ?? 2;
  const backoffMs = options.backoffMs ?? 600;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? REQUEST_INTERVAL_MS;
  const throttlePauses = options.throttlePausesMs ?? THROTTLE_PAUSES_MS;
  const maxPages = options.maxPages ?? 40;
  const concurrency = Math.max(1, options.concurrency ?? 3);
  const log = options.log ?? (() => {});
  const pageSize = options.pageSize ?? PAGE_SIZE;
  /** Page size per operation (name with suffix) after a 07 at the default size. */
  const reducedPageSize = new Map<string, number>();

  const resolved = new Map<string, number>();
  const byOperation: { [operation: string]: number } = {};
  let requests = 0;

  /** Earliest start of the next request. */
  let nextStart = 0;
  /** No request starts before this (a rate limit pause). */
  let pausedUntil = 0;
  /** Rate limit episodes in a row without a successful request in between. */
  let episodes = 0;

  /** Wait for this request's turn. Returns when it starts; throws when that would be past the deadline. */
  async function takeTurn(deadline: number): Promise<number> {
    for (;;) {
      const at = Math.max(now(), nextStart, pausedUntil);
      if (at >= deadline) throw new G2bDeadlineError();
      nextStart = at + intervalMs;
      const wait = at - now();
      if (wait > 0) await sleep(wait);
      // A pause that began while this request waited holds it back too.
      if (pausedUntil <= at) return at;
    }
  }

  /**
   * A rate limit answer to a request that started at `startedAt`. Returns true when the
   * request may go again (after the pause), false when it should fail.
   */
  function onThrottle(err: G2bError, startedAt: number, opName: string, deadline: number): boolean {
    // Sent before the current pause began: part of the burst that caused it.
    if (startedAt >= pausedUntil) {
      if (episodes >= throttlePauses.length) return false;
      const wait = Math.max(throttlePauses[episodes], Math.min(err.retryAfterMs ?? 0, MAX_RETRY_AFTER_MS));
      episodes++;
      pausedUntil = now() + wait;
      log(`[g2b] ${opName}: rate limited (${safe(err.message)}); every request pauses ${wait}ms (${episodes}/${throttlePauses.length})`);
    }
    return pausedUntil < deadline;
  }

  const safe = (text: string) => redactSecret(text, serviceKey);

  function buildUrl(variant: ServiceVariant, operation: string, params: QueryParams): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === "") continue;
      if (k === "serviceKey") continue;
      qs.set(k, String(v));
    }
    qs.set("type", "json");
    // URLSearchParams encodes the decoded key exactly once.
    qs.set("serviceKey", serviceKey);
    return `${variant.baseUrl}/${operation}${variant.suffix}?${qs.toString()}`;
  }

  async function fetchOnce(url: string, opName: string, deadline: number) {
    const remaining = deadline - now();
    if (remaining <= 0) throw new G2bDeadlineError();
    const limit = Math.min(timeoutMs, remaining);
    const cutByDeadline = limit < timeoutMs;
    const timedOut = () => (cutByDeadline ? new G2bDeadlineError() : new G2bError("timeout", `요청 시간 초과(${timeoutMs}ms)`));
    requests++;
    byOperation[opName] = (byOperation[opName] ?? 0) + 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limit);
    try {
      let res: Response;
      try {
        res = await fetchImpl(url, { signal: controller.signal, headers: { accept: "application/json" }, cache: "no-store" });
      } catch (err) {
        if (controller.signal.aborted) throw timedOut();
        throw new G2bError("network", `네트워크 오류: ${safe(describeFetchError(err))}`);
      }
      let text: string;
      try {
        text = await res.text();
      } catch (err) {
        if (controller.signal.aborted) throw timedOut();
        throw new G2bError("network", `응답 읽기 오류: ${safe(err instanceof Error ? err.message : String(err))}`);
      }
      try {
        return parseEnvelope(text, res.status);
      } catch (err) {
        if (err instanceof G2bError && err.kind === "throttle") err.retryAfterMs = retryAfterMs(res.headers.get("retry-after"), now());
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(url: string, opName: string, deadline: number) {
    let attempt = 0;
    for (;;) {
      const startedAt = await takeTurn(deadline);
      try {
        const env = await fetchOnce(url, opName, deadline);
        // An answer to a request sent before the pause says nothing about whether the limit is over.
        if (startedAt >= pausedUntil) episodes = 0;
        return env;
      } catch (err) {
        // A rate limit has its own pauses and does not use up the retries for other errors.
        const throttled = err instanceof G2bError && err.kind === "throttle";
        if (throttled && onThrottle(err, startedAt, opName, deadline)) continue;
        const retryable = !throttled && err instanceof G2bError && err.retryable;
        const wait = backoffMs * 2 ** attempt + Math.floor(Math.random() * backoffMs);
        // A retry that could not start before the deadline is not worth the wait.
        const outOfTime = retryable && now() + wait >= deadline;
        if (!retryable || attempt >= retries || outOfTime) {
          if (err instanceof G2bError) {
            // Name the operation; never let the key into the message.
            err.message = safe(`${opName}: ${err.message}`);
            throw err;
          }
          throw new G2bError("unknown", safe(`${opName}: ${err instanceof Error ? err.message : String(err)}`));
        }
        log(`[g2b] ${opName} retry ${attempt + 1}/${retries} in ${wait}ms: ${err instanceof Error ? safe(err.message) : "error"}`);
        attempt++;
        await sleep(wait);
      }
    }
  }

  /**
   * Page 1 at this operation's page size. A 07 at the default size is retried
   * once at SAFE_PAGE_SIZE; the smaller size is kept for this operation only
   * if that retry succeeds (a second 07 means the window was the problem).
   */
  async function firstPage(variant: ServiceVariant, operation: string, params: QueryParams, deadline: number) {
    const opName = `${operation}${variant.suffix}`;
    const size = reducedPageSize.get(opName) ?? pageSize;
    try {
      return { env: await request(buildUrl(variant, operation, { ...params, pageNo: 1, numOfRows: size }), opName, deadline), size };
    } catch (err) {
      const sizeRejected = err instanceof G2bError && err.kind === "range";
      if (!sizeRejected || size <= SAFE_PAGE_SIZE) throw err;
      log(`[g2b] ${opName}: numOfRows=${size} rejected (${(err as G2bError).code}); retrying with ${SAFE_PAGE_SIZE}`);
      try {
        const env = await request(buildUrl(variant, operation, { ...params, pageNo: 1, numOfRows: SAFE_PAGE_SIZE }), opName, deadline);
        reducedPageSize.set(opName, SAFE_PAGE_SIZE);
        return { env, size: SAFE_PAGE_SIZE };
      } catch (again) {
        if (again instanceof G2bError && again.kind === "range") {
          log(`[g2b] ${opName}: numOfRows=${SAFE_PAGE_SIZE} rejected too; the query range, not the page size, is out of bounds (keeping ${size})`);
        }
        throw again;
      }
    }
  }

  async function listOn(variant: ServiceVariant, operation: string, params: QueryParams, pageCap: number, deadline: number): Promise<ListResult> {
    const opName = `${operation}${variant.suffix}`;
    const started = Date.now();
    const { env: first, size } = await firstPage(variant, operation, params, deadline);
    const totalCount = first.totalCount;
    const totalPages = Math.max(1, Math.ceil(totalCount / size));
    const lastPage = Math.min(totalPages, pageCap);
    const pages: G2bItem[][] = [first.items];
    let truncated = totalPages > pageCap;

    const rest: number[] = [];
    for (let p = 2; p <= lastPage; p++) rest.push(p);
    let cursor = 0;
    let fetched = 1;
    const worker = async () => {
      while (cursor < rest.length) {
        const p = rest[cursor++];
        const env = await request(buildUrl(variant, operation, { ...params, pageNo: p, numOfRows: size }), opName, deadline);
        pages[p - 1] = env.items;
        fetched++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, rest.length) }, worker));

    const items = pages.flatMap((p) => p ?? []);
    if (items.length < Math.min(totalCount, lastPage * size)) truncated = true;
    log(
      `[g2b] ${opName} ${describeParams(params)} → ${items.length}/${totalCount} rows, ${fetched} page(s)` +
        `${truncated ? " (truncated)" : ""} in ${Date.now() - started}ms`,
    );
    return { items, totalCount, pages: fetched, truncated, variant: variant.id };
  }

  return {
    async list(service, operation, params, listOptions) {
      const pageCap = Math.max(1, listOptions?.maxPages ?? maxPages);
      const deadline = listOptions?.deadline ?? Number.POSITIVE_INFINITY;
      const known = resolved.get(service.name);
      const all = service.variants.map((_, i) => i);
      const order = known === undefined ? all : [known, ...all.filter((i) => i !== known)];
      for (let n = 0; n < order.length; n++) {
        const variant = service.variants[order[n]];
        try {
          const result = await listOn(variant, operation, params, pageCap, deadline);
          if (known === undefined) {
            resolved.set(service.name, order[n]);
            if (n > 0) log(`[g2b] ${service.name}: using address "${variant.id}"`);
          }
          return result;
        } catch (err) {
          // Before an address is settled, "no such service" and "key not registered" move on.
          // Once settled, only a missing operation does (a key error there is real).
          const moveOn = known === undefined ? shouldTryNextVariant(err) : err instanceof G2bError && err.kind === "noService";
          if (!moveOn || n === order.length - 1) {
            if (err instanceof G2bKeyError) {
              throw new G2bKeyError(
                `${err.message}. 공공데이터포털에서 ${service.name}(${service.datasetId}) 활용신청 승인과 Decoding 키를 확인하세요.`,
                err.code,
              );
            }
            throw err;
          }
          const e = err as G2bError;
          log(`[g2b] ${service.name}: address "${variant.id}" unavailable for ${operation} (${e.code || e.kind}); trying the next one`);
        }
      }
      throw new G2bError("unknown", `${service.name}: no address configured`);
    },
    variantOf(service) {
      const i = resolved.get(service.name);
      return i === undefined ? null : service.variants[i].id;
    },
    stats() {
      return { requests, byOperation: { ...byOperation } };
    },
  };
}

/** A Retry-After header (seconds or an HTTP date) in ms, or undefined. */
export function retryAfterMs(header: string | null, nowMs: number): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - nowMs;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** "fetch failed (ENOTFOUND)": undici hides the reason in `cause`. */
function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  const code = cause && typeof cause === "object" && "code" in cause ? String((cause as { code: unknown }).code) : "";
  return code ? `${err.message} (${code})` : err.message;
}

function describeParams(params: QueryParams): string {
  const keys = ["inqryDiv", "inqryBgnDt", "inqryEndDt", "bidNtceNo", "bfSpecRgstNo"];
  return keys
    .filter((k) => params[k] !== undefined)
    .map((k) => `${k}=${params[k]}`)
    .join(" ");
}

export { redactUrl };
