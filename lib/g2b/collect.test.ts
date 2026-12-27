import { describe, expect, it } from "vitest";
import type { G2bClient, ListResult, QueryParams } from "./client";
import { runCollect } from "./collect";
import type { G2bItem } from "./envelope";
import { G2bError } from "./envelope";
import { BID_SERVICE, OPS, type ServiceSpec } from "./spec";
import {
  ITEM_CANCELLED,
  ITEM_NEGOTIATION,
  ITEM_NOT_SW,
  ITEM_QUALIFICATION_CHANGED,
  ITEM_SW_BY_LICENSE,
  LICENSE_ROWS,
  PRESPEC_ITEMS,
  REGION_ROWS,
} from "./__fixtures__/g2b";

const NOW = new Date("2026-11-30T05:35:00Z");

interface Call {
  service: string;
  operation: string;
  params: QueryParams;
}

/** A fake API: list items per operation and inqryDiv, recorded calls. */
function fakeClient(opts: { rangeFails?: boolean } = {}): { client: G2bClient; calls: Call[] } {
  const calls: Call[] = [];
  const result = (items: G2bItem[]): ListResult => ({ items, totalCount: items.length, pages: 1, truncated: false, variant: "v1.3" });
  const client: G2bClient = {
    async list(service: ServiceSpec, operation: string, params: QueryParams) {
      calls.push({ service: service.name, operation, params });
      const div = params.inqryDiv;
      switch (operation) {
        case OPS.bidListServc:
          return result(div === "1" ? [ITEM_NEGOTIATION, ITEM_NOT_SW, ITEM_SW_BY_LICENSE, ITEM_CANCELLED] : [ITEM_QUALIFICATION_CHANGED, ITEM_CANCELLED]);
        case OPS.bidLicenseLimit:
        case OPS.bidRegion: {
          const rows = operation === OPS.bidLicenseLimit ? LICENSE_ROWS : REGION_ROWS;
          if (div === "1") {
            if (opts.rangeFails) throw new G2bError("param", "[10] 잘못된 요청 파라미터", { code: "10" });
            return result(rows);
          }
          return result(rows.filter((r) => r.bidNtceNo === params.bidNtceNo && r.bidNtceOrd === params.bidNtceOrd));
        }
        case OPS.bidAttachments:
          return result([]);
        case OPS.prespecListServc:
          return result(div === "1" ? PRESPEC_ITEMS : []);
        default:
          throw new Error(`unexpected operation ${operation}`);
      }
    },
    variantOf: (s) => (s.name === BID_SERVICE.name ? "v1.3" : "2025"),
    stats: () => ({ requests: calls.length, byOperation: {} }),
  };
  return { client, calls };
}

describe("runCollect (dry run, fake API)", () => {
  it("collects both tracks, keeps only SW notices, and shares one eligibility range query", async () => {
    const { client, calls } = fakeClient();
    const s = await runCollect({ now: NOW, client, dryRun: true, log: () => {} });
    expect(s.status).toBe("ok");
    const [reg, chg, preReg, preChg] = s.steps;
    expect([reg.name, reg.fetched, reg.kept]).toEqual(["bids-registered", 4, 3]);
    expect([chg.name, chg.fetched, chg.kept]).toEqual(["bids-changed", 2, 2]);
    expect([preReg.name, preReg.fetched, preReg.kept]).toEqual(["prespecs-registered", 2, 1]);
    expect(preChg.kept).toBe(0);

    const range = (op: string) => calls.filter((c) => c.operation === op && c.params.inqryDiv === "1");
    expect(range(OPS.bidLicenseLimit)).toHaveLength(1);
    expect(range(OPS.bidRegion)).toHaveLength(1);
    // The eligibility range reaches 24 h further back than the notice window.
    expect(range(OPS.bidRegion)[0].params.inqryBgnDt).toBe("202611271435");
    expect(calls.find((c) => c.operation === OPS.bidListServc)?.params.inqryBgnDt).toBe("202611281435");
    // Notices posted inside the window are covered by the range. The cancelled one was posted
    // before it and has no 면허 rows in the range, so only its 면허제한 is looked up per notice;
    // its region rows were in the range, so 지역 needs no extra call.
    const perNotice = calls.filter((c) => c.params.inqryDiv === "2" && c.operation !== OPS.bidAttachments);
    expect(perNotice.map((c) => [c.operation, c.params.bidNtceNo, c.params.bidNtceOrd])).toEqual([
      [OPS.bidLicenseLimit, "R26BK90000505", "000"],
    ]);
    expect(s.lookups).toEqual({ license: "range+per-notice", region: "range", attachments: "per-notice", basePrice: "skipped", lateAttachments: "skipped" });
    // v1.3: notices without attachment URLs are looked up one by one (the 협상 one has URLs).
    const attach = calls.filter((c) => c.operation === OPS.bidAttachments).map((c) => c.params.bidNtceNo);
    expect(attach.sort()).toEqual(["R26BK90000202", "R26BK90000404", "R26BK90000505"]);
    // 업무구분코드 용역 goes with every attachment lookup.
    expect(calls.filter((c) => c.operation === OPS.bidAttachments).every((c) => c.params.bsnsDivCd === "5")).toBe(true);

    const ids = (s.sample ?? []).map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(["R26BK90000101-000", "R26BK90000404-000", "R26BK90000505-000", "R26BK90000202-001"]));
    expect(ids).not.toContain("R26BK90000303-000");
  });

  it("falls back to per-notice lookups when the range query is rejected", async () => {
    const { client, calls } = fakeClient({ rangeFails: true });
    const s = await runCollect({ now: NOW, client, dryRun: true, log: () => {}, includePrespecs: false });
    expect(s.status).toBe("ok");
    expect(s.lookups.license).toBe("per-notice");
    const perNotice = calls.filter((c) => c.operation === OPS.bidLicenseLimit && c.params.inqryDiv === "2");
    expect(perNotice.length).toBeGreaterThan(0);
    expect(perNotice[0].params).toMatchObject({ bidNtceOrd: expect.stringMatching(/^\d{3}$/) });
    expect(s.steps[0].warnings.join(" ")).toContain("기간 조회 실패");
    // Title-SW notices first; then the one whose title does not rule SW out ("업무환경 개선"):
    // its 1468 row makes it SW. Facility work ("청소 및 경비") is not looked up.
    const looked = perNotice.map((c) => c.params.bidNtceNo);
    expect(looked).toContain("R26BK90000404");
    expect(looked).not.toContain("R26BK90000303");
    expect(looked.indexOf("R26BK90000404")).toBe(looked.length - 1);
    expect(s.steps[0].kept).toBe(3);
    const region = calls.filter((c) => c.operation === OPS.bidRegion && c.params.inqryDiv === "2").map((c) => c.params.bidNtceNo);
    expect(region).toContain("R26BK90000404");
  });

  it("reports error when the notice list itself fails", async () => {
    const client: G2bClient = {
      async list() {
        throw new G2bError("quota", "[22] LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR", { code: "22" });
      },
      variantOf: () => null,
      stats: () => ({ requests: 0, byOperation: {} }),
    };
    const s = await runCollect({ now: NOW, client, dryRun: true, log: () => {}, includePrespecs: false });
    expect(s.status).toBe("error");
    expect(s.steps[0].error).toContain("22");
  });

  it("refuses to run without a service key or database settings", async () => {
    const saved = { ...process.env };
    try {
      delete process.env.DATA_GO_KR_SERVICE_KEY;
      await expect(runCollect({ now: NOW, log: () => {} })).rejects.toThrow("DATA_GO_KR_SERVICE_KEY");
      const { client } = fakeClient();
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SECRET_KEY;
      await expect(runCollect({ now: NOW, client, log: () => {} })).rejects.toThrow("SUPABASE_SECRET_KEY");
    } finally {
      process.env = saved;
    }
  });
});
