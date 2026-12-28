// Response envelope parsing and typed errors for 공공데이터포털 조달청 APIs.
// Pure (no I/O): the HTTP client in client.ts feeds it the body text.
//
// Shapes handled (see spec.ts [S2]):
// - JSON  { response: { header: { resultCode, resultMsg }, body: { items, totalCount, pageNo, numOfRows } } }
//   `items` may be an array, { item: [...] }, { item: {...} }, "" or missing.
// - JSON errors wrapped under another top-level key, e.g.
//   { "nkoneps.com.response.ResponseError": { header: {...} } } (UNVERIFIED wrapper name; any key works).
// - XML gateway errors <OpenAPI_ServiceResponse><cmmMsgHeader><returnReasonCode>30</returnReasonCode>...
//   which data.go.kr returns even when type=json was asked for.

import { RESULT_CODES } from "./spec";

export type G2bItem = { [key: string]: unknown };

export type G2bErrorKind =
  | "range" // 07: window or page size out of range
  | "quota" // 22: daily traffic limit
  | "throttle" // 23 / HTTP 429: too many requests in a short time
  | "key" // 20/21/30/31/32/33: service key not usable for this service
  | "noService" // 12 / HTTP 404: no such service or operation
  | "param" // 06/08/10/11: bad request parameters
  | "server" // 01/02/05 / HTTP 5xx: transient on their side
  | "http" // other HTTP status
  | "network" // fetch failed
  | "timeout" // our timeout fired
  | "parse" // body is neither JSON envelope nor XML error
  | "unknown"; // a result code we do not know

const RETRYABLE: ReadonlySet<G2bErrorKind> = new Set(["throttle", "server", "network", "timeout"]);

export class G2bError extends Error {
  readonly kind: G2bErrorKind;
  /** resultCode / returnReasonCode, or "" when the failure had none. */
  readonly code: string;
  readonly httpStatus: number | undefined;
  readonly retryable: boolean;
  /** Retry-After of a rate limit answer, when the server sent one (client.ts). */
  retryAfterMs?: number;

  constructor(kind: G2bErrorKind, message: string, opts: { code?: string; httpStatus?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = "G2bError";
    this.kind = kind;
    this.code = opts.code ?? "";
    this.httpStatus = opts.httpStatus;
    this.retryable = opts.retryable ?? RETRYABLE.has(kind);
  }
}

/** 07: the query window (or page size) is outside what the API accepts. */
export class G2bRangeError extends G2bError {
  constructor(message: string, code = "07") {
    super("range", message, { code });
    this.name = "G2bRangeError";
  }
}

/** The run's time budget ran out before (or while) this request could be made. Not retried. */
export class G2bDeadlineError extends G2bError {
  constructor(message = "수집 실행 시간 예산 초과") {
    super("timeout", message, { retryable: false });
    this.name = "G2bDeadlineError";
  }
}

/** 22: the daily traffic limit of this operation is used up. Retrying today does not help. */
export class G2bQuotaError extends G2bError {
  constructor(message: string, code = "22") {
    super("quota", message, { code });
    this.name = "G2bQuotaError";
  }
}

/** 20/21/30/31/32/33: the service key is missing, unregistered for this API, expired or blocked. */
export class G2bKeyError extends G2bError {
  constructor(message: string, code: string) {
    super("key", message, { code });
    this.name = "G2bKeyError";
  }
}

/**
 * Errors after which no further per-notice request of the same kind is worth sending in this run:
 * the quota is used up, the key is refused, the time is over, or the API still limits the rate
 * after every pause the client makes (client.ts).
 */
export const stopsLookups = (err: unknown): boolean =>
  err instanceof G2bQuotaError || err instanceof G2bKeyError || err instanceof G2bDeadlineError || (err instanceof G2bError && err.kind === "throttle");

export interface Envelope {
  resultCode: string;
  resultMsg: string;
  items: G2bItem[];
  totalCount: number;
  pageNo: number;
}

const isObject = (v: unknown): v is { [k: string]: unknown } => typeof v === "object" && v !== null && !Array.isArray(v);

const codeIn = (list: readonly string[], code: string) => list.includes(code);

/** A typed error for a non-OK result code. `03` (no data) is not an error: see parseEnvelope. */
export function errorForCode(code: string, resultMsg: string, httpStatus?: number): G2bError {
  const msg = `[${code}] ${resultMsg || "오류"}`;
  if (codeIn(RESULT_CODES.range, code)) return new G2bRangeError(`${msg} (조회기간 또는 페이지 크기 범위 초과)`, code);
  if (codeIn(RESULT_CODES.quota, code)) return new G2bQuotaError(`${msg} (오늘 트래픽 한도 초과)`, code);
  if (codeIn(RESULT_CODES.key, code)) return new G2bKeyError(`${msg} (서비스키 확인 필요)`, code);
  if (codeIn(RESULT_CODES.throttle, code)) return new G2bError("throttle", msg, { code, httpStatus });
  if (codeIn(RESULT_CODES.noService, code)) return new G2bError("noService", msg, { code, httpStatus });
  if (codeIn(RESULT_CODES.param, code)) return new G2bError("param", msg, { code, httpStatus });
  if (codeIn(RESULT_CODES.server, code)) return new G2bError("server", msg, { code, httpStatus });
  return new G2bError("unknown", msg, { code, httpStatus });
}

/** data.go.kr item lists come as an array, `{ item: [...] }`, `{ item: {...} }`, "" or nothing. */
export function normalizeItems(items: unknown): G2bItem[] {
  const list = Array.isArray(items) ? items : isObject(items) && "item" in items ? items.item : [];
  if (Array.isArray(list)) return list.filter(isObject);
  return isObject(list) ? [list] : [];
}

function toInt(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

/** The `{ resultCode, resultMsg }` header of a JSON response, wherever it sits. */
function findHeader(json: unknown): { resultCode: string; resultMsg: string; body: unknown } | null {
  if (!isObject(json)) return null;
  const candidates: unknown[] = [json.response, ...Object.values(json), json];
  for (const c of candidates) {
    if (!isObject(c) || !isObject(c.header)) continue;
    const code = c.header.resultCode;
    if (typeof code !== "string" && typeof code !== "number") continue;
    const msg = c.header.resultMsg;
    return { resultCode: String(code).trim(), resultMsg: typeof msg === "string" ? msg.trim() : "", body: c.body };
  }
  return null;
}

function xmlTag(text: string, tag: string): string | null {
  const m = text.match(new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`));
  return m ? m[1] : null;
}

/**
 * Parse one response body. Returns the envelope for 00 (ok) and 03 (no data,
 * as zero items); throws a typed G2bError for everything else.
 */
export function parseEnvelope(text: string, httpStatus = 200): Envelope {
  const trimmed = text.trim();
  let json: unknown = undefined;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      json = JSON.parse(trimmed);
    } catch {
      json = undefined;
    }
  }

  if (json !== undefined) {
    const header = findHeader(json);
    if (!header) {
      if (httpStatus >= 400) throw statusError(httpStatus);
      throw new G2bError("parse", "응답에 결과코드(header.resultCode)가 없습니다");
    }
    const { resultCode, resultMsg } = header;
    if (codeIn(RESULT_CODES.noData, resultCode)) {
      return { resultCode, resultMsg, items: [], totalCount: 0, pageNo: 1 };
    }
    if (!codeIn(RESULT_CODES.ok, resultCode)) throw errorForCode(resultCode, resultMsg, httpStatus);
    const body = isObject(header.body) ? header.body : {};
    const items = normalizeItems(body.items);
    return {
      resultCode,
      resultMsg,
      items,
      totalCount: toInt(body.totalCount, items.length),
      pageNo: toInt(body.pageNo, 1),
    };
  }

  // XML: gateway errors (cmmMsgHeader) or an XML body when JSON was not honoured.
  const code = xmlTag(trimmed, "returnReasonCode") ?? xmlTag(trimmed, "resultCode");
  if (code !== null) {
    const msg = xmlTag(trimmed, "returnAuthMsg") ?? xmlTag(trimmed, "errMsg") ?? xmlTag(trimmed, "resultMsg") ?? "";
    if (codeIn(RESULT_CODES.noData, code)) return { resultCode: code, resultMsg: msg, items: [], totalCount: 0, pageNo: 1 };
    if (codeIn(RESULT_CODES.ok, code)) {
      // An OK XML body means type=json was ignored; we do not parse XML items.
      throw new G2bError("parse", "XML 응답을 받았습니다(type=json 미적용)", { code });
    }
    throw errorForCode(code, msg, httpStatus);
  }

  if (httpStatus >= 400) throw statusError(httpStatus);
  // Empty bodies and HTML error pages are usually a gateway hiccup: retry them.
  const looksTransient = trimmed === "" || /^<!doctype html|^<html/i.test(trimmed);
  throw new G2bError("parse", "응답을 해석할 수 없습니다", { retryable: looksTransient });
}

export function statusError(status: number): G2bError {
  if (status === 404) return new G2bError("noService", `HTTP 404 (서비스 또는 오퍼레이션 없음)`, { httpStatus: status });
  if (status === 429) return new G2bError("throttle", `HTTP 429`, { httpStatus: status });
  if (status >= 500) return new G2bError("server", `HTTP ${status}`, { httpStatus: status });
  return new G2bError("http", `HTTP ${status}`, { httpStatus: status });
}

// ---- secrets ---------------------------------------------------------------------

/** The URL with the serviceKey query value replaced, safe to log. */
export function redactUrl(url: string): string {
  return url.replace(/([?&]serviceKey=)[^&#]*/gi, "$1***");
}

/** `text` with every spelling of `secret` (raw, URL-encoded, form-encoded) replaced. */
export function redactSecret(text: string, secret: string): string {
  if (!secret) return redactUrl(text);
  let out = text;
  const forms = new Set([secret, encodeURIComponent(secret), new URLSearchParams({ k: secret }).toString().slice(2)]);
  for (const f of forms) if (f) out = out.split(f).join("***");
  return redactUrl(out);
}
