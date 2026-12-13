import { describe, expect, it } from "vitest";
import { G2bError, G2bKeyError, G2bQuotaError, G2bRangeError, normalizeItems, parseEnvelope, redactSecret, redactUrl } from "./envelope";
import { errorEnvelope, gatewayXmlError, ITEM_NEGOTIATION, okEnvelope, wrappedErrorEnvelope } from "./__fixtures__/g2b";

describe("parseEnvelope: result codes", () => {
  it("00 returns items and totalCount", () => {
    const env = parseEnvelope(okEnvelope([ITEM_NEGOTIATION], 1234));
    expect(env.items).toHaveLength(1);
    expect(env.items[0].bidNtceNo).toBe("R26BK90000101");
    expect(env.totalCount).toBe(1234);
  });

  it("03 (no data) is an empty list, not an error", () => {
    const env = parseEnvelope(errorEnvelope("03", "데이터없음 에러"));
    expect(env.items).toEqual([]);
    expect(env.totalCount).toBe(0);
  });

  it("07 is a range error", () => {
    const err = catchError(() => parseEnvelope(errorEnvelope("07", "입력범위값 초과 에러")));
    expect(err).toBeInstanceOf(G2bRangeError);
    expect(err.code).toBe("07");
    expect(err.retryable).toBe(false);
  });

  it("22 is a quota error", () => {
    const err = catchError(() => parseEnvelope(errorEnvelope("22", "LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR")));
    expect(err).toBeInstanceOf(G2bQuotaError);
    expect(err.retryable).toBe(false);
  });

  it("29 (blocked IP) from the XML gateway stops like a key error, 04 is a parameter error", () => {
    const blocked = catchError(() => parseEnvelope(gatewayXmlError("29", "BLACKLIST_IP_ACCESS_ERROR"), 200));
    expect(blocked).toBeInstanceOf(G2bKeyError);
    expect(blocked.code).toBe("29");
    const http = catchError(() => parseEnvelope(gatewayXmlError("04", "HTTP_ERROR"), 200));
    expect(http).toBeInstanceOf(G2bError);
    expect(http.kind).toBe("param");
    expect(http.retryable).toBe(false);
  });

  it("30 and 31 from the XML gateway are key errors", () => {
    for (const [code, msg] of [
      ["30", "SERVICE_KEY_IS_NOT_REGISTERED_ERROR"],
      ["31", "DEADLINE_HAS_EXPIRED_ERROR"],
    ]) {
      const err = catchError(() => parseEnvelope(gatewayXmlError(code, msg), 200));
      expect(err).toBeInstanceOf(G2bKeyError);
      expect(err.code).toBe(code);
      expect(err.message).toContain(msg);
    }
  });

  it("finds the header under another top-level key", () => {
    const err = catchError(() => parseEnvelope(wrappedErrorEnvelope("08", "필수값 입력 에러")));
    expect(err.kind).toBe("param");
  });

  it("23 (per-second) and 01/05 are retryable, 12 means no such service", () => {
    expect(catchError(() => parseEnvelope(errorEnvelope("23", "too fast"))).retryable).toBe(true);
    expect(catchError(() => parseEnvelope(errorEnvelope("05", "timeout"))).retryable).toBe(true);
    expect(catchError(() => parseEnvelope(gatewayXmlError("12", "NO_OPENAPI_SERVICE_ERROR"))).kind).toBe("noService");
  });

  it("HTTP status errors without a code", () => {
    expect(catchError(() => parseEnvelope("Not Found", 404)).kind).toBe("noService");
    const e502 = catchError(() => parseEnvelope("<html>Bad Gateway</html>", 502));
    expect(e502.kind).toBe("server");
    expect(e502.retryable).toBe(true);
  });

  it("an empty 200 body is a retryable parse error; JSON without a header is not", () => {
    expect(catchError(() => parseEnvelope("", 200)).retryable).toBe(true);
    const e = catchError(() => parseEnvelope(JSON.stringify({ hello: "world" })));
    expect(e.kind).toBe("parse");
    expect(e.retryable).toBe(false);
  });
});

describe("normalizeItems", () => {
  it("accepts every envelope variant", () => {
    expect(normalizeItems([{ a: 1 }])).toEqual([{ a: 1 }]);
    expect(normalizeItems({ item: [{ a: 1 }, { a: 2 }] })).toHaveLength(2);
    expect(normalizeItems({ item: { a: 1 } })).toEqual([{ a: 1 }]);
    expect(normalizeItems("")).toEqual([]);
    expect(normalizeItems(undefined)).toEqual([]);
  });
});

describe("redaction", () => {
  it("removes the service key from URLs and messages", () => {
    const key = "abc+DEF/ghi==";
    const url = `https://apis.data.go.kr/x/op?pageNo=1&serviceKey=${encodeURIComponent(key)}&type=json`;
    expect(redactUrl(url)).toBe("https://apis.data.go.kr/x/op?pageNo=1&serviceKey=***&type=json");
    const msg = `failed ${url} with raw ${key} and form ${new URLSearchParams({ k: key }).toString().slice(2)}`;
    const out = redactSecret(msg, key);
    expect(out).not.toContain(key);
    expect(out).not.toContain(encodeURIComponent(key));
    expect(out).not.toContain("abc%2BDEF");
  });
});

function catchError(fn: () => unknown): G2bError {
  try {
    fn();
  } catch (err) {
    if (err instanceof G2bError) return err;
    throw err;
  }
  throw new Error("expected a G2bError");
}
