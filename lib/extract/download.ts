import "server-only";

// Attachment download with SSRF guards.
//
// Notice attachments come from the 나라장터 OpenAPI (ntceSpecDocUrl1..10 and
// the 첨부파일 operation, see lib/g2b/spec.ts and normalize.ts). Their URLs
// point at 나라장터 file servers, e.g.
//   https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=…
// but the values are data from an outside service, so before any request:
// - only http(s), no credentials in the URL
// - the host must be an allowed 나라장터 / 조달청 host (suffix match on a dot
//   boundary), extendable with BIDPILOT_ATTACHMENT_HOSTS (comma separated)
// - every address the host resolves to must be public (no loopback, private,
//   link-local, CGNAT, multicast or reserved ranges)
// - redirects are followed by hand (at most 3), re-checking each target
// - 20 s for the whole download, 15 MB at most (Content-Length and streamed)
// A failure a later try may not hit (timeout, connection or DNS error, HTTP
// 408 / 429 / 5xx) is marked `transient`; the job retries it after a backoff
// without spending one of the notice's attempts (lib/extract/job.ts).

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export const DEFAULT_ALLOWED_HOSTS: readonly string[] = ["g2b.go.kr", "pps.go.kr"];
export const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;
export const DOWNLOAD_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
/** Generic client name; no contact details of the owner. */
const USER_AGENT = "Mozilla/5.0 (compatible; BidPilotAttachmentFetcher/1.0)";

// ---- URL and address checks -------------------------------------------------------

/** Allowed host suffixes: the defaults plus BIDPILOT_ATTACHMENT_HOSTS. */
export function allowedHosts(env: { [key: string]: string | undefined } = process.env): string[] {
  const extra = (env.BIDPILOT_ATTACHMENT_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase().replace(/^\*?\./, ""))
    .filter((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h));
  return [...new Set([...DEFAULT_ALLOWED_HOSTS, ...extra])];
}

/** True when `host` is one of `suffixes` or a subdomain of one (dot boundary). */
export function hostAllowed(host: string, suffixes: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return suffixes.some((s) => h === s || h.endsWith(`.${s}`));
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; error: string };

export function checkUrl(raw: string, suffixes: readonly string[]): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "잘못된 URL" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, error: `허용하지 않는 프로토콜(${url.protocol})` };
  if (url.username || url.password) return { ok: false, error: "URL에 계정 정보가 있음" };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return { ok: false, error: "IP 주소 URL은 허용하지 않음" };
  if (!hostAllowed(host, suffixes)) return { ok: false, error: `허용하지 않는 호스트(${host})` };
  return { ok: true, url };
}

function ipv4Private(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && p[2] === 0) ||
    (a === 192 && b === 0 && p[2] === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && p[2] === 100) ||
    (a === 203 && b === 0 && p[2] === 113) ||
    a >= 224
  );
}

/** True for any address a server-side fetch must not reach (non-public or unparseable). */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return ipv4Private(ip);
  if (kind !== 6) return true;
  const v6 = ip.toLowerCase();
  if (v6.includes(".")) {
    // ::ffff:1.2.3.4 (mapped) or ::1.2.3.4 (compatible): judge the IPv4 part; any other mix is refused.
    return /^::(ffff:)?\d{1,3}(\.\d{1,3}){3}$/.test(v6) ? ipv4Private(v6.slice(v6.lastIndexOf(":") + 1)) : true;
  }
  if (v6 === "::" || v6 === "::1") return true;
  if (v6.startsWith("::ffff:") || v6.startsWith("::")) return true; // mapped/compatible in hex form: refuse rather than decode
  const first = parseInt(v6.split(":")[0] || "0", 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if (v6.startsWith("64:ff9b:") || v6.startsWith("100:") || v6.startsWith("2001:db8:")) return true;
  return false;
}

export type Resolver = (host: string) => Promise<string[]>;

const systemResolver: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

// ---- download ---------------------------------------------------------------------

export interface DownloadOptions {
  fetch?: typeof fetch;
  resolve?: Resolver;
  timeoutMs?: number;
  maxBytes?: number;
  /** Aborts the download (e.g. the job's time budget). */
  signal?: AbortSignal;
  hosts?: readonly string[];
}

export type DownloadResult =
  | { ok: true; bytes: Uint8Array; contentType: string | null; filename: string | null; finalUrl: string }
  | { ok: false; status: "blocked" | "failed" | "unsupported"; error: string; transient?: boolean };

/** HTTP statuses of a file server that is down, overloaded or rate limiting for now. */
export function transientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** File name from a Content-Disposition header (RFC 6266 / 5987), or null. */
export function dispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[2].trim().replace(/^"|"$/g, ""));
    } catch {
      /* fall through */
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header);
  const value = plain ? (plain[2] ?? plain[1]).trim() : "";
  return value || null;
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function abortReason(err: unknown, timeoutMs: number): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "TimeoutError") return `시간 초과(${Math.round(timeoutMs / 1000)}초)`;
  if (name === "AbortError") return "작업 시간 한도로 중단";
  const msg = err instanceof Error ? err.message : String(err);
  return `연결 실패(${msg.slice(0, 120)})`;
}

/** Download one attachment within the guards described at the top of this file. */
export async function downloadAttachment(rawUrl: string, options: DownloadOptions = {}): Promise<DownloadResult> {
  const doFetch = options.fetch ?? fetch;
  const resolve = options.resolve ?? systemResolver;
  const timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_DOWNLOAD_BYTES;
  const hosts = options.hosts ?? allowedHosts();
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);

  let current = rawUrl;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const check = checkUrl(current, hosts);
      if (!check.ok) return { ok: false, status: "blocked", error: check.error };
      let addresses: string[];
      try {
        addresses = await resolve(check.url.hostname);
      } catch {
        return { ok: false, status: "failed", error: `호스트 주소를 찾지 못함(${check.url.hostname})`, transient: true };
      }
      if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
        return { ok: false, status: "blocked", error: `공인 주소가 아닌 호스트(${check.url.hostname})` };
      }

      const res = await doFetch(check.url, {
        method: "GET",
        redirect: "manual",
        signal,
        headers: { "user-agent": USER_AGENT, accept: "*/*" },
        cache: "no-store",
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        await res.body?.cancel().catch(() => undefined);
        if (!location) return { ok: false, status: "failed", error: `리디렉션 주소 없음(HTTP ${res.status})` };
        current = new URL(location, check.url).toString();
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, status: "failed", error: `HTTP ${res.status}`, ...(transientHttpStatus(res.status) ? { transient: true } : {}) };
      }
      const length = Number(res.headers.get("content-length") ?? "");
      if (Number.isFinite(length) && length > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, status: "unsupported", error: `파일이 너무 큼(${Math.round(length / 1048576)}MB)` };
      }
      const bytes = await readCapped(res, maxBytes);
      if (!bytes) return { ok: false, status: "unsupported", error: `파일이 너무 큼(${Math.round(maxBytes / 1048576)}MB 초과)` };
      return {
        ok: true,
        bytes,
        contentType: res.headers.get("content-type"),
        filename: dispositionFilename(res.headers.get("content-disposition")),
        finalUrl: check.url.toString(),
      };
    }
    return { ok: false, status: "failed", error: `리디렉션이 너무 많음(${MAX_REDIRECTS}회 초과)` };
  } catch (err) {
    return { ok: false, status: "failed", error: abortReason(err, timeoutMs), transient: true };
  }
}
