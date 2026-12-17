import { describe, expect, it, vi } from "vitest";
import { allowedHosts, checkUrl, dispositionFilename, downloadAttachment, hostAllowed, isPrivateAddress } from "./download";
import { selectAttachments } from "./select";

const HOSTS = ["g2b.go.kr", "pps.go.kr"];
const publicDns = async () => ["211.43.11.20"];

function response(body: BodyInit | null, init: ResponseInit & { headers?: Record<string, string> } = {}): Response {
  return new Response(body, init);
}

describe("URL checks", () => {
  it("allows 나라장터 / 조달청 hosts on a dot boundary only", () => {
    expect(hostAllowed("www.g2b.go.kr", HOSTS)).toBe(true);
    expect(hostAllowed("g2b.go.kr", HOSTS)).toBe(true);
    expect(hostAllowed("file.pps.go.kr.", HOSTS)).toBe(true);
    expect(hostAllowed("evilg2b.go.kr", HOSTS)).toBe(false);
    expect(hostAllowed("g2b.go.kr.evil.com", HOSTS)).toBe(false);
  });

  it("rejects other protocols, credentials, IP literals and other hosts", () => {
    expect(checkUrl("https://www.g2b.go.kr:8081/ep/co/fileDownload.do?fileSeq=1", HOSTS).ok).toBe(true);
    expect(checkUrl("ftp://www.g2b.go.kr/x", HOSTS).ok).toBe(false);
    expect(checkUrl("file:///etc/passwd", HOSTS).ok).toBe(false);
    expect(checkUrl("https://user:pw@www.g2b.go.kr/x", HOSTS).ok).toBe(false);
    expect(checkUrl("http://127.0.0.1/x", HOSTS).ok).toBe(false);
    expect(checkUrl("http://[::1]/x", HOSTS).ok).toBe(false);
    expect(checkUrl("https://example.com/x", HOSTS).ok).toBe(false);
    expect(checkUrl("not a url", HOSTS).ok).toBe(false);
  });

  it("adds hosts from BIDPILOT_ATTACHMENT_HOSTS", () => {
    expect(allowedHosts({ BIDPILOT_ATTACHMENT_HOSTS: " *.data.go.kr, bad host ,files.example.org" })).toEqual(["g2b.go.kr", "pps.go.kr", "data.go.kr", "files.example.org"]);
    expect(allowedHosts({})).toEqual(HOSTS);
  });

  it("knows which addresses are not public", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "nonsense"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["211.43.11.20", "8.8.8.8", "172.32.0.1", "2001:4860:4860::8888", "::ffff:8.8.8.8"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it("reads file names from Content-Disposition", () => {
    expect(dispositionFilename(`attachment; filename*=UTF-8''%EC%9E%85%EC%B0%B0%EA%B3%B5%EA%B3%A0.hwp`)).toBe("입찰공고.hwp");
    expect(dispositionFilename('attachment; filename="rfp.pdf"')).toBe("rfp.pdf");
    expect(dispositionFilename(null)).toBeNull();
  });
});

describe("downloadAttachment", () => {
  it("downloads from an allowed host", async () => {
    const fetchMock = vi.fn(async () => response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "application/pdf" } }));
    const r = await downloadAttachment("https://www.g2b.go.kr/f?x=1", { fetch: fetchMock as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS });
    expect(r).toMatchObject({ ok: true, contentType: "application/pdf" });
    if (r.ok) expect([...r.bytes]).toEqual([1, 2, 3]);
    const init = (fetchMock.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect(init.redirect).toBe("manual");
  });

  it("never fetches a host outside the allowlist or one that resolves to a private address", async () => {
    const fetchMock = vi.fn();
    expect(await downloadAttachment("https://intranet.example.com/x", { fetch: fetchMock as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS })).toMatchObject({ ok: false, status: "blocked" });
    expect(await downloadAttachment("https://www.g2b.go.kr/x", { fetch: fetchMock as unknown as typeof fetch, resolve: async () => ["10.0.0.5"], hosts: HOSTS })).toMatchObject({ ok: false, status: "blocked" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("re-checks every redirect target", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(null, { status: 302, headers: { location: "https://file.g2b.go.kr/real" } }))
      .mockResolvedValueOnce(response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }));
    const r = await downloadAttachment("https://www.g2b.go.kr/x", { fetch: fetchMock as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS });
    expect(r).toMatchObject({ ok: false, status: "blocked" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("follows an allowed redirect", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response(null, { status: 301, headers: { location: "/download/2" } }))
      .mockResolvedValueOnce(response("ok", { status: 200 }));
    const r = await downloadAttachment("https://www.g2b.go.kr/x", { fetch: fetchMock as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS });
    expect(r).toMatchObject({ ok: true, finalUrl: "https://www.g2b.go.kr/download/2" });
  });

  it("enforces the size cap from Content-Length and while streaming", async () => {
    const big = vi.fn(async () => response("x", { status: 200, headers: { "content-length": String(20 * 1024 * 1024) } }));
    expect(await downloadAttachment("https://www.g2b.go.kr/x", { fetch: big as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS })).toMatchObject({ ok: false, status: "unsupported" });

    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(1024));
        c.close();
      },
    });
    const chunked = vi.fn(async () => response(stream, { status: 200 }));
    expect(await downloadAttachment("https://www.g2b.go.kr/x", { fetch: chunked as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS, maxBytes: 3000 })).toMatchObject({ ok: false, status: "unsupported" });
  });

  it("reports HTTP errors, network errors and timeouts as failed", async () => {
    const http = vi.fn(async () => response("err", { status: 503 }));
    expect(await downloadAttachment("https://www.g2b.go.kr/x", { fetch: http as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS })).toMatchObject({ ok: false, status: "failed", error: "HTTP 503" });

    const net = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await downloadAttachment("https://www.g2b.go.kr/x", { fetch: net as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS })).toMatchObject({ ok: false, status: "failed" });

    const slow = vi.fn((_url: URL, init: RequestInit) => new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason))));
    const r = await downloadAttachment("https://www.g2b.go.kr/x", { fetch: slow as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS, timeoutMs: 20 });
    expect(r).toMatchObject({ ok: false, status: "failed" });
    if (!r.ok) expect(r.error).toContain("시간 초과");
  });

  it("marks failures a later try may not hit as transient: 5xx, 429, 408, network errors, timeouts, DNS", async () => {
    const get = (status: number) => downloadAttachment("https://www.g2b.go.kr/x", { fetch: (async () => response("x", { status })) as unknown as typeof fetch, resolve: publicDns, hosts: HOSTS });
    for (const status of [500, 502, 503, 504, 429, 408]) expect(await get(status)).toMatchObject({ ok: false, status: "failed", transient: true });
    for (const status of [400, 403, 404, 410]) {
      const r = await get(status);
      expect(r).toMatchObject({ ok: false, status: "failed" });
      expect(r).not.toHaveProperty("transient");
    }
    const net = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await downloadAttachment("https://www.g2b.go.kr/x", { fetch: net, resolve: publicDns, hosts: HOSTS })).toMatchObject({ transient: true });
    const noDns = async () => {
      throw new Error("ENOTFOUND");
    };
    expect(await downloadAttachment("https://www.g2b.go.kr/x", { fetch: net, resolve: noDns, hosts: HOSTS })).toMatchObject({ status: "failed", transient: true });
    // A blocked host is never transient.
    expect(await downloadAttachment("https://example.com/x", { fetch: net, resolve: publicDns, hosts: HOSTS })).not.toHaveProperty("transient");
  });
});

describe("selectAttachments", () => {
  it("prefers 공고문, 제안요청서, 과업지시서, 규격서, caps at 4 and skips formats it never reads", () => {
    const list = [
      { name: "가격산출내역서 서식.hwp", url: "u1" },
      { name: "과업지시서.pdf", url: "u2" },
      { name: "첨부서류 일체.zip", url: "u3" },
      { name: "제안요청서.hwpx", url: "u4" },
      { name: "입찰공고문.hwp", url: "u5" },
      { name: "규격서.pdf", url: "u6" },
      { name: "참고자료.hwp", url: "u7" },
      { name: "입찰공고문.hwp", url: "u5" },
      { name: "견적서.xlsx", url: "u8" },
    ];
    const { selected, skipped } = selectAttachments(list);
    expect(selected.map((a) => a.name)).toEqual(["입찰공고문.hwp", "제안요청서.hwpx", "과업지시서.pdf", "규격서.pdf"]);
    expect(skipped.map((s) => s.name).sort()).toEqual(["가격산출내역서 서식.hwp", "견적서.xlsx", "참고자료.hwp", "첨부서류 일체.zip"].sort());
    expect(skipped.every((s) => s.status === "skipped")).toBe(true);
  });

  it("reads .zip and .docx, ranks boilerplate packs last and skips other archives and spreadsheets", () => {
    const { selected, skipped } = selectAttachments([
      { name: "청렴계약 이행각서.hwp", url: "u1" },
      { name: "입찰공고문.zip", url: "u2" },
      { name: "제안요청서.docx", url: "u3" },
      { name: "용역 일반조건.pdf", url: "u4" },
      { name: "과업지시서.hwp", url: "u5" },
      { name: "첨부.7z", url: "u6" },
      { name: "산출내역서.xlsx", url: "u7" },
    ]);
    expect(selected.map((a) => a.name)).toEqual(["입찰공고문.zip", "제안요청서.docx", "과업지시서.hwp", "청렴계약 이행각서.hwp"]);
    expect(skipped).toEqual([
      { name: "첨부.7z", url: "u6", status: "skipped", error: "압축 파일(.7z)은 읽지 않음" },
      { name: "산출내역서.xlsx", url: "u7", status: "skipped", error: "읽지 않는 형식(.xlsx)" },
      { name: "용역 일반조건.pdf", url: "u4", status: "skipped", error: "공고당 최대 4개만 읽음" },
    ]);
  });

  it("tries files without an extension", () => {
    expect(selectAttachments([{ name: "첨부 파일 1", url: "u" }]).selected).toHaveLength(1);
  });
});
