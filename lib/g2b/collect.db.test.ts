// runCollect against an in-memory stand-in for the supabase-js query builder,
// to exercise the database path (reads, upserts, run rows, links) without a server.

import { describe, expect, it } from "vitest";
import type { AdminClient } from "../supabase/admin";
import type { G2bClient, ListResult, QueryParams } from "./client";
import { NO_SW_NOTICE_WARNING, RUN_IN_PROGRESS_REASON, runCollect, UNREADABLE_NOTICES_WARNING, ZERO_NOTICE_WARNING } from "./collect";
import { G2bError, G2bQuotaError, type G2bItem } from "./envelope";
import { INQRY_DIV, LATE_ATTACHMENT_LOOKUP_CAP, OPS, type ServiceSpec } from "./spec";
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

type Row = { [k: string]: unknown };
type Filter = (r: Row) => boolean;

function memoryDb(opts: { withoutMigration0004?: boolean } = {}) {
  const tables: { [t: string]: Map<string, Row> } = { bids: new Map(), prespecs: new Map(), collection_runs: new Map() };
  if (!opts.withoutMigration0004) tables.job_claims = new Map();
  const writes: { table: string; op: string; payload: unknown }[] = [];
  const rpcs: { fn: string; args: unknown }[] = [];
  let seq = 0;
  const now = () => new Date().toISOString();
  const missing = (table: string) => ({ data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` } });

  function currentBids(): Map<string, Row> {
    const latest = new Map<string, Row>();
    for (const r of tables.bids.values()) {
      const prev = latest.get(String(r.bid_no));
      if (!prev || String(r.bid_ord) > String(prev.bid_ord)) latest.set(String(r.bid_no), r);
    }
    return new Map([...latest.values()].map((r) => [String(r.id), { ...r, cancelled: String(r.notice_kind ?? "").includes("취소") }]));
  }

  /** select("a,b,alias:col->key"): every column, plus aliased JSON paths (PostgREST syntax). */
  function project(row: Row, columns: string | null): Row {
    if (!columns) return row;
    const out: Row = { ...row };
    for (const part of columns.split(",")) {
      const m = part.trim().match(/^(\w+):(\w+)->(\w+)$/);
      if (!m) continue;
      const json = row[m[2]] as Row | null | undefined;
      out[m[1]] = json && typeof json === "object" && m[3] in json ? json[m[3]] : null;
    }
    return out;
  }

  function exec(table: string, op: string, payload: unknown, options: { onConflict?: string; ignoreDuplicates?: boolean } | undefined, filters: Filter[], single: boolean, columns: string | null) {
    // bids_current (0004): the latest 차수 of each 공고번호, with `cancelled`.
    const t = table === "bids_current" ? currentBids() : tables[table];
    if (!t) return missing(table);
    const match = () => [...t.values()].filter((r) => filters.every((f) => f(r)));
    if (op !== "select") writes.push({ table, op, payload });
    if (op === "select") return { data: match().map((r) => project(r, columns)), error: null };
    if (op === "insert") {
      const p = payload as Row;
      // 0004 collection_runs_one_running_idx: one 'running' row per (job, coalesce(track, '')).
      if (table === "collection_runs" && !opts.withoutMigration0004 && p.status === "running") {
        const busy = [...t.values()].some((r) => r.status === "running" && r.job === p.job && (r.track ?? "") === (p.track ?? ""));
        if (busy) return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "collection_runs_one_running_idx"' } };
      }
      const row: Row = { id: ++seq, started_at: now(), fetched: 0, kept: 0, upserted: 0, ...p };
      t.set(String(row.id), row);
      return { data: single ? row : [row], error: null };
    }
    if (op === "upsert") {
      const list = Array.isArray(payload) ? (payload as Row[]) : [payload as Row];
      const keyOf = (r: Row) => (options?.onConflict ?? "id").split(",").map((c) => String(r[c])).join("/");
      const inserted: Row[] = [];
      for (const p of list) {
        const key = keyOf(p);
        const prev = t.get(key);
        if (prev && options?.ignoreDuplicates) continue;
        const row = { collected_at: prev?.collected_at ?? now(), ...(prev ?? {}), ...p };
        t.set(key, row);
        inserted.push(row);
      }
      return { data: inserted, error: null };
    }
    if (op === "update") {
      if (opts.withoutMigration0004 && table === "collection_runs" && (payload as Row).status === "warning") {
        return { data: null, error: { code: "23514", message: 'new row for relation "collection_runs" violates check constraint "collection_runs_status_check"' } };
      }
      const rows = match();
      for (const r of rows) Object.assign(r, payload);
      return { data: rows, error: null };
    }
    if (op === "delete") {
      const rows = match();
      for (const [k, r] of t) if (rows.includes(r)) t.delete(k);
      return { data: rows, error: null };
    }
    throw new Error(`op ${op}`);
  }

  const db = {
    from(table: string) {
      let op = "select";
      let payload: unknown = null;
      let options: { onConflict?: string; ignoreDuplicates?: boolean } | undefined;
      let single = false;
      let columns: string | null = null;
      const filters: Filter[] = [];
      const b = {
        select: (c?: string) => ((columns = op === "select" ? (c ?? null) : columns), b),
        insert: (p: unknown) => ((op = "insert"), (payload = p), b),
        upsert: (p: unknown, o?: typeof options) => ((op = "upsert"), (payload = p), (options = o), b),
        update: (p: unknown) => ((op = "update"), (payload = p), b),
        delete: () => ((op = "delete"), b),
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
        in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), b),
        gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), b),
        lt: (c: string, v: string) => (filters.push((r) => String(r[c]) < v), b),
        is: (c: string, v: null) => (filters.push((r) => (r[c] ?? null) === v), b),
        order: () => b,
        limit: () => b,
        single: () => ((single = true), b),
        then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
          try {
            resolve(exec(table, op, payload, options, filters, single, columns));
          } catch (e) {
            reject(e);
          }
        },
      };
      return b;
    },
    async rpc(fn: string, args: unknown) {
      rpcs.push({ fn, args });
      if (opts.withoutMigration0004) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn}` } };
      return { data: 3, error: null };
    },
  };
  return { db: db as unknown as AdminClient, tables, writes, rpcs };
}

function fakeApi(): G2bClient {
  const result = (items: G2bItem[]): ListResult => ({ items, totalCount: items.length, pages: 1, truncated: false, variant: "2025" });
  return {
    async list(_s: ServiceSpec, operation: string, params: QueryParams) {
      const div = params.inqryDiv;
      if (operation === OPS.bidListServc)
        return result(div === "1" ? [ITEM_NEGOTIATION, ITEM_NOT_SW, ITEM_SW_BY_LICENSE] : [ITEM_QUALIFICATION_CHANGED, ITEM_CANCELLED]);
      if (operation === OPS.bidLicenseLimit) return result(div === "1" ? LICENSE_ROWS : []);
      if (operation === OPS.bidRegion) return result(div === "1" ? REGION_ROWS : []);
      if (operation === OPS.prespecListServc) return result(div === "1" ? PRESPEC_ITEMS : []);
      return result([]);
    },
    variantOf: () => "2025",
    stats: () => ({ requests: 0, byOperation: {} }),
  };
}

const NOW = new Date("2026-11-30T05:35:00Z");

describe("runCollect with a database", () => {
  it("writes SW notices, 사전규격, run rows and links; a second run preserves extraction", async () => {
    const { db, tables, writes } = memoryDb();
    const first = await runCollect({ now: NOW, client: fakeApi(), db, log: () => {} });
    expect(first.status).toBe("ok");

    const bids = tables.bids;
    expect([...bids.keys()].sort()).toEqual(["R26BK90000101-000", "R26BK90000202-001", "R26BK90000404-000", "R26BK90000505-000"]);
    expect([...bids.values()].every((r) => r.requirements_status === "api_only" && r.is_sw === true)).toBe(true);

    // Bulk upserts: identical key sets, never collected_at (it keeps the insert default).
    for (const w of writes.filter((x) => x.op === "upsert" && x.table !== "job_claims")) {
      const keys = (w.payload as Row[]).map((r) => Object.keys(r).sort().join(","));
      expect(new Set(keys).size).toBe(1);
      expect(keys[0].split(",")).not.toContain("collected_at");
    }

    const runs = [...tables.collection_runs.values()];
    expect(runs.map((r) => [r.track, r.status])).toEqual([
      ["bids-registered", "ok"],
      ["bids-changed", "ok"],
      ["prespecs-registered", "ok"],
      ["prespecs-changed", "ok"],
    ]);
    expect(runs[0]).toMatchObject({ job: "collect", fetched: 3, kept: 2, upserted: 2 });
    expect(runs.every((r) => typeof r.finished_at === "string")).toBe(true);

    expect(tables.prespecs.get("R26BD90000011")?.linked_bid_ids).toEqual(["R26BK90000101-000"]);
    expect(tables.prespecs.has("R26BD90000022")).toBe(false);

    // Once a day the raw payloads of long-closed notices are pruned.
    expect(first.pruned).toBe(3);

    // The extraction job reads the attachments (keeping the collector's API items) …
    const row = bids.get("R26BK90000101-000")!;
    const extractedAt = "2026-11-30T05:40:00.000Z";
    Object.assign(row, {
      requirements_status: "extracted",
      summary: "요약",
      updated_at: extractedAt,
      requirements: [...(row.requirements as Row[]), { id: "x", title: "x", rule: { type: "manual", reason: "r" }, source: { kind: "attachment", label: "l", quote: "q" } }],
    });

    // … and the next run (forced: within the recent-run window) keeps it.
    const second = await runCollect({ now: NOW, client: fakeApi(), db, log: () => {}, force: true });
    expect(second.steps[0].preserved).toBe(1);
    expect(bids.get("R26BK90000101-000")).toMatchObject({ requirements_status: "extracted", summary: "요약", updated_at: extractedAt });
    expect(second.pruned).toBeNull(); // once per KST day
    expect(bids.get("R26BK90000202-001")?.requirements_status).toBe("api_only");
    expect(tables.prespecs.get("R26BD90000011")?.linked_bid_ids).toEqual(["R26BK90000101-000"]);

    // Without force, a run right after another one is skipped.
    const third = await runCollect({ now: NOW, client: fakeApi(), db, log: () => {} });
    expect(third.status).toBe("skipped");
  });

  it("closes its run rows as errors when the database fails mid-run", async () => {
    const { db, tables } = memoryDb();
    const broken = {
      from(table: string) {
        if (table === "bids") throw new Error("connection reset");
        return db.from(table as "collection_runs");
      },
    } as unknown as AdminClient;
    await expect(runCollect({ now: NOW, client: fakeApi(), db: broken, log: () => {} })).rejects.toThrow("connection reset");
    const runs = [...tables.collection_runs.values()];
    expect(runs.map((r) => r.status)).toEqual(["error", "error"]);
    expect(String(runs[0].error)).toContain("connection reset");
  });
});

/** A configurable fake API: list items per track, eligibility rows by range and by number. */
function scriptedApi(script: {
  registered?: G2bItem[];
  changed?: G2bItem[];
  license?: G2bItem[];
  region?: G2bItem[];
  /** 기초금액 rows, answered by 공고번호. */
  basis?: G2bItem[];
  /** 용역 list items, answered by 공고번호 (inqryDiv=2). */
  byNo?: G2bItem[];
  onCall?: (operation: string, params: QueryParams) => void;
  /** An error to throw for this request, if any. */
  fail?: (operation: string, params: QueryParams) => Error | null;
}): G2bClient & { calls: { operation: string; params: QueryParams }[] } {
  const calls: { operation: string; params: QueryParams }[] = [];
  const result = (items: G2bItem[]): ListResult => ({ items, totalCount: items.length, pages: 1, truncated: false, variant: "2025" });
  const byNumber = (rows: G2bItem[], params: QueryParams) => rows.filter((r) => r.bidNtceNo === params.bidNtceNo && r.bidNtceOrd === params.bidNtceOrd);
  return {
    calls,
    async list(_s: ServiceSpec, operation: string, params: QueryParams) {
      calls.push({ operation, params });
      script.onCall?.(operation, params);
      const failure = script.fail?.(operation, params);
      if (failure) throw failure;
      const div = params.inqryDiv;
      if (operation === OPS.bidListServc && div === INQRY_DIV.byNumber) return result((script.byNo ?? []).filter((r) => r.bidNtceNo === params.bidNtceNo));
      if (operation === OPS.bidListServc) return result((div === INQRY_DIV.registered ? script.registered : script.changed) ?? []);
      if (operation === OPS.bidLicenseLimit || operation === OPS.bidRegion) {
        const rows = (operation === OPS.bidLicenseLimit ? script.license : script.region) ?? [];
        // The range only has rows registered in the last 72 h: none of the stored, older notice.
        return result(div === INQRY_DIV.byNumber ? byNumber(rows, params) : rows.filter((r) => r.bidNtceNo !== OLD_NO));
      }
      if (operation === OPS.bidBasisAmountServc) return result((script.basis ?? []).filter((r) => r.bidNtceNo === params.bidNtceNo));
      return result([]);
    },
    variantOf: () => "2025",
    stats: () => ({ requests: calls.length, byOperation: {} }),
  };
}

const OLD_NO = "R26BK90000606";
/** Posted a week before the window, SW only through its 1468 licence; its 변경 arrives on the changed track. */
const ITEM_OLD_CHANGED: G2bItem = {
  bidNtceNo: OLD_NO,
  bidNtceOrd: "000",
  ntceKindNm: "변경공고",
  bidNtceDt: "2026-11-20 10:00:00",
  bidNtceNm: "2027년 업무 효율화 용역",
  ntceInsttNm: "국가기관",
  cntrctCnclsMthdNm: "제한경쟁",
  sucsfbidMthdNm: "협상에의한계약",
  bidClseDt: "2026-12-11 10:00:00",
  chgDt: "2026-11-30 09:00:00",
  chgNtceRsn: "입찰마감일시 연장",
};
const OLD_LICENSE: G2bItem = { bidNtceNo: OLD_NO, bidNtceOrd: "000", lmtGrpNo: "1", lcnsLmtNm: "소프트웨어사업자(컴퓨터관련서비스사업)/1468", permsnIndstrytyList: "" };

describe("runCollect: what is written, and when", () => {
  it("keeps updating a stored notice whose only SW signal is a 1468 licence, and looks up its unread 면허제한", async () => {
    const { db, tables } = memoryDb();
    tables.bids.set(`${OLD_NO}-000`, {
      id: `${OLD_NO}-000`,
      bid_no: OLD_NO,
      bid_ord: "000",
      title: "2027년 업무 효율화 용역",
      is_sw: true,
      changed_at: null,
      requirements_status: "extracted",
      requirements: [],
      raw: { item: {}, licenseLimit: null, region: null },
      attachments: [],
      keywords: [],
      scope: [],
      updated_at: "2026-11-25T00:00:00.000Z",
    });
    const api = scriptedApi({ registered: [ITEM_NEGOTIATION], changed: [ITEM_OLD_CHANGED], license: [...LICENSE_ROWS, OLD_LICENSE], region: REGION_ROWS });
    const s = await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });
    expect(s.status).toBe("ok");

    const row = tables.bids.get(`${OLD_NO}-000`)!;
    // The 변경 (new close_at, changed_at) is written, and the notice stays SW.
    expect(row.changed_at).toBe("2026-11-30T00:00:00.000Z");
    expect(row.close_at).toBe("2026-12-11T01:00:00.000Z");
    expect(row.is_sw).toBe(true);
    expect(row.requirements_status).toBe("api_only");
    // Its 면허제한 had never been read: looked up per notice (the range does not reach that far back).
    const perNotice = api.calls.filter((c) => c.params.inqryDiv === INQRY_DIV.byNumber).map((c) => [c.operation, c.params.bidNtceNo]);
    expect(perNotice).toContainEqual([OPS.bidLicenseLimit, OLD_NO]);
    expect((row.requirements as Row[]).map((r) => r.id)).toContain("license");
    expect(s.steps[1]).toMatchObject({ name: "bids-changed", kept: 1, inserted: 0, upserted: 1 });

    // Later runs that do not look it up keep the rows read (raw.licenseLimit), so it is not
    // taken for "never looked up" again: per-notice 면허 lookups over three runs are [1, 0, 0].
    const lookups = [perNotice.filter((c) => c[0] === OPS.bidLicenseLimit && c[1] === OLD_NO).length];
    for (let run = 0; run < 2; run++) {
      let afterFirstWrite: unknown = "not seen";
      const again = scriptedApi({
        registered: [ITEM_NEGOTIATION],
        changed: [ITEM_OLD_CHANGED],
        license: [...LICENSE_ROWS, OLD_LICENSE],
        region: REGION_ROWS,
        // The 면허제한 range call comes right after the first write.
        onCall: (operation, params) => {
          if (operation === OPS.bidLicenseLimit && params.inqryDiv !== INQRY_DIV.byNumber) afterFirstWrite = (tables.bids.get(`${OLD_NO}-000`)!.raw as Row).licenseLimit;
        },
      });
      await runCollect({ now: new Date(NOW.getTime() + (run + 1) * 5 * 3_600_000), client: again, db, log: () => {}, includePrespecs: false, force: true });
      lookups.push(again.calls.filter((c) => c.params.inqryDiv === INQRY_DIV.byNumber && c.operation === OPS.bidLicenseLimit && c.params.bidNtceNo === OLD_NO).length);
      expect(afterFirstWrite).toEqual([OLD_LICENSE]);
      expect((tables.bids.get(`${OLD_NO}-000`)!.raw as Row).licenseLimit).toEqual([OLD_LICENSE]);
    }
    expect(lookups).toEqual([1, 0, 0]);
    expect(tables.bids.get(`${OLD_NO}-000`)!.is_sw).toBe(true);
  });

  it("keeps an extracted notice's 참가가능지역 when a run does not look the region up (list fallback is not a change)", async () => {
    const { db, tables } = memoryDb();
    const item = { ...ITEM_NEGOTIATION, prtcptLmtRgnNm: "경기도" };
    const region = [{ bidNtceNo: "R26BK90000101", bidNtceOrd: "000", prtcptPsblRgnNm: "경기도 수원시" }];
    const id = "R26BK90000101-000";
    const regionItem = () => (tables.bids.get(id)!.requirements as Row[]).find((r) => r.id === "region") as { rule: unknown; source: { label: string } };

    await runCollect({ now: NOW, client: scriptedApi({ registered: [item], license: LICENSE_ROWS, region }), db, log: () => {}, includePrespecs: false });
    expect(regionItem()).toMatchObject({ rule: { type: "region", allowed: ["경기도 수원시"] }, source: { label: "참가가능지역정보" } });
    const looked = regionItem();
    const extractedAt = "2026-11-30T05:40:00.000Z";
    const row = tables.bids.get(id)!;
    Object.assign(row, {
      requirements_status: "extracted",
      summary: "요약",
      updated_at: extractedAt,
      requirements: [...(row.requirements as Row[]), { id: "x", title: "x", rule: { type: "manual", reason: "r" }, source: { kind: "attachment", label: "l", quote: "q" } }],
    });

    const runs = [
      // the 지역 range fails (no per-notice lookup: this notice was looked up before)
      { client: scriptedApi({ registered: [item], license: LICENSE_ROWS, region, fail: (op, p) => (op === OPS.bidRegion && p.inqryDiv !== INQRY_DIV.byNumber ? new Error("region range down") : null) }) },
      // the API is slow: no optional lookup at all
      { client: scriptedApi({ registered: [item], license: LICENSE_ROWS, region }), budgetMs: -1 },
      // the range works again
      { client: scriptedApi({ registered: [item], license: LICENSE_ROWS, region }) },
    ];
    for (const r of runs) {
      const s = await runCollect({ now: NOW, db, log: () => {}, includePrespecs: false, force: true, ...r });
      expect(s.steps[0].preserved).toBe(1);
      expect(tables.bids.get(id)).toMatchObject({ requirements_status: "extracted", summary: "요약", updated_at: extractedAt });
      expect(regionItem()).toEqual(looked);
      expect((tables.bids.get(id)!.raw as Row).region).toEqual(region);
    }
  });

  it("looks up the 참가가능지역 of a stored notice that only has the list's 참가제한지역", async () => {
    const { db, tables } = memoryDb();
    const item = { ...ITEM_OLD_CHANGED, bidNtceNm: "2027년 정보시스템 유지관리 용역", prtcptLmtRgnNm: "경기도" };
    tables.bids.set(`${OLD_NO}-000`, {
      id: `${OLD_NO}-000`,
      bid_no: OLD_NO,
      bid_ord: "000",
      is_sw: true,
      changed_at: "2026-11-30T00:00:00.000Z",
      requirements_status: "api_only",
      requirements: [{ id: "region", title: "참가 가능 지역", rule: { type: "region", allowed: ["경기"] }, source: { kind: "api", label: "입찰공고 참가제한지역", quote: "경기도 소재 업체" } }],
      raw: { item: {}, licenseLimit: [OLD_LICENSE], region: null },
      attachments: [],
      keywords: [],
      scope: [],
      updated_at: "2026-11-30T00:10:00.000Z",
    });
    const rows = [{ bidNtceNo: OLD_NO, bidNtceOrd: "000", prtcptPsblRgnNm: "경기도" }, { bidNtceNo: OLD_NO, bidNtceOrd: "000", prtcptPsblRgnNm: "서울특별시" }];
    const api = scriptedApi({ changed: [item], region: rows });
    await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });
    expect(api.calls.some((c) => c.operation === OPS.bidRegion && c.params.inqryDiv === INQRY_DIV.byNumber && c.params.bidNtceNo === OLD_NO)).toBe(true);
    const region = (tables.bids.get(`${OLD_NO}-000`)!.requirements as Row[]).find((r) => r.id === "region");
    expect(region).toMatchObject({ rule: { type: "region", allowed: ["경기", "서울"] }, source: { label: "참가가능지역정보" } });
  });

  it("writes a new 차수 (취소공고) of a stored notice that is SW only through 1468, while 면허제한 cannot be read", async () => {
    const { db, tables } = memoryDb();
    tables.bids.set(`${OLD_NO}-000`, {
      id: `${OLD_NO}-000`,
      bid_no: OLD_NO,
      bid_ord: "000",
      title: "2027년 업무 효율화 용역",
      is_sw: true,
      notice_kind: "등록공고",
      changed_at: null,
      close_at: "2026-12-11T01:00:00.000Z",
      requirements_status: "extracted",
      requirements: [],
      raw: { item: {}, licenseLimit: [OLD_LICENSE], region: null },
      attachments: [],
      keywords: [],
      scope: [],
      updated_at: "2026-11-25T00:00:00.000Z",
    });
    const cancelled = { ...ITEM_OLD_CHANGED, bidNtceOrd: "001", ntceKindNm: "취소공고", bidNtceDt: "2026-11-30 09:00:00", chgDt: "2026-11-30 09:00:00", chgNtceRsn: "사업 취소" };
    const api = scriptedApi({ registered: [ITEM_NEGOTIATION, cancelled], changed: [cancelled], fail: (op) => (op === OPS.bidLicenseLimit ? new G2bQuotaError("일일 트래픽 초과") : null) });
    const s = await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });
    expect(s.status).toBe("ok");
    expect(tables.bids.get(`${OLD_NO}-001`)).toMatchObject({ notice_kind: "취소공고", is_sw: true, requirements_status: "api_only" });

    // bids_current (0004): the latest 차수 of each 공고번호, then `cancelled` is filtered out.
    const all = [...tables.bids.values()];
    const latest = (rows: Row[]) => {
      const out = new Map<string, Row>();
      for (const r of rows) if (!out.has(String(r.bid_no)) || String(r.bid_ord) > String(out.get(String(r.bid_no))!.bid_ord)) out.set(String(r.bid_no), r);
      return [...out.values()];
    };
    const open = (rows: Row[]) => latest(rows).filter((r) => !/취소/.test(String(r.notice_kind ?? "")));
    expect(open(all).map((r) => r.bid_no)).not.toContain(OLD_NO);
    // The query used before 0004 filters is_sw first; the 취소 차수 is SW, so it still wins.
    expect(open(all.filter((r) => r.is_sw === true)).map((r) => r.bid_no)).not.toContain(OLD_NO);
  });

  it("looks up 면허제한 for a new 차수 of a stored 공고번호 before other notices that might be SW", async () => {
    const { db, tables } = memoryDb();
    tables.bids.set(`${OLD_NO}-000`, { id: `${OLD_NO}-000`, bid_no: OLD_NO, bid_ord: "000", is_sw: true, requirements_status: "extracted", requirements: [], raw: {}, attachments: [], keywords: [], scope: [] });
    const amended = { ...ITEM_OLD_CHANGED, bidNtceOrd: "001", bidNtceDt: "2026-11-30 09:00:00", bidClseDt: "2026-12-20 10:00:00" };
    // Not SW by its title either, closing sooner: it would come first if urgency alone decided.
    const maybe = { ...ITEM_OLD_CHANGED, bidNtceNo: "R26BK90000707", ntceKindNm: "등록공고", bidNtceDt: "2026-11-30 08:00:00", bidClseDt: "2026-12-04 10:00:00", chgDt: "" };
    const amendedLicense = { ...OLD_LICENSE, bidNtceOrd: "001" };
    const api = scriptedApi({
      registered: [maybe, amended],
      license: [amendedLicense],
      fail: (op, p) => (op === OPS.bidLicenseLimit && p.inqryDiv !== INQRY_DIV.byNumber ? new Error("range rejected") : null),
    });
    await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });
    const order = api.calls.filter((c) => c.operation === OPS.bidLicenseLimit && c.params.inqryDiv === INQRY_DIV.byNumber).map((c) => c.params.bidNtceNo);
    expect(order).toEqual([OLD_NO, "R26BK90000707"]);
    expect(tables.bids.get(`${OLD_NO}-001`)).toMatchObject({ is_sw: true });
    expect(tables.bids.has("R26BK90000707-000")).toBe(false);
  });

  it("keeps the is_sw a stored 변경 차수 got from its own 면허제한 when a later run cannot read it", async () => {
    const { db, tables } = memoryDb();
    tables.bids.set(`${OLD_NO}-000`, {
      id: `${OLD_NO}-000`,
      bid_no: OLD_NO,
      bid_ord: "000",
      title: "2027년 업무 효율화 용역",
      is_sw: true,
      notice_kind: "등록공고",
      changed_at: null,
      close_at: "2026-12-11T01:00:00.000Z",
      requirements_status: "extracted",
      requirements: [],
      raw: { item: {}, licenseLimit: [OLD_LICENSE], region: null },
      attachments: [],
      keywords: [],
      scope: [],
      updated_at: "2026-11-25T00:00:00.000Z",
    });
    // The 변경 drops 1468: its own 면허제한 lists another 업종 only.
    const amended = { ...ITEM_OLD_CHANGED, bidNtceOrd: "001", bidNtceDt: "2026-11-30 09:00:00" };
    const amendedLicense = { bidNtceNo: OLD_NO, bidNtceOrd: "001", lmtGrpNo: "1", lcnsLmtNm: "정보통신공사업/0036", permsnIndstrytyList: "" };
    const runs: ((op: string, p: QueryParams) => Error | null)[] = [
      () => null, // read
      (op, p) => (op === OPS.bidLicenseLimit && p.inqryDiv !== INQRY_DIV.byNumber ? new Error("range down") : null), // not read
      () => null, // read again
    ];
    const seen: unknown[] = [];
    for (const fail of runs) {
      await runCollect({ now: NOW, client: scriptedApi({ changed: [amended], license: [amendedLicense], fail }), db, log: () => {}, includePrespecs: false, force: true });
      const row = tables.bids.get(`${OLD_NO}-001`)!;
      seen.push([row.is_sw, (row.raw as Row).licenseLimit !== null]);
    }
    expect(seen).toEqual([
      [false, true],
      [false, true],
      [false, true],
    ]);
    // The 1468-only 차수 it amends is untouched.
    expect(tables.bids.get(`${OLD_NO}-000`)!.is_sw).toBe(true);
  });

  it("writes the notice list before the optional lookups start", async () => {
    const { db, tables } = memoryDb();
    let storedWhenLookupsStarted: string[] | null = null;
    const api = scriptedApi({
      registered: [ITEM_NEGOTIATION, ITEM_NOT_SW],
      license: LICENSE_ROWS,
      region: REGION_ROWS,
      onCall: (operation) => {
        if (operation === OPS.bidLicenseLimit && storedWhenLookupsStarted === null) storedWhenLookupsStarted = [...tables.bids.keys()];
      },
    });
    await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });
    expect(storedWhenLookupsStarted).toEqual(["R26BK90000101-000"]);
    // … and the second write adds what the lookups found.
    expect((tables.bids.get("R26BK90000101-000")!.requirements as Row[]).map((r) => r.id)).toEqual(["license", "region"]);
  });

  it("skips the optional lookups when over the time budget but still saves the list", async () => {
    const { db, tables } = memoryDb();
    const api = scriptedApi({ registered: [ITEM_NEGOTIATION], license: LICENSE_ROWS, region: REGION_ROWS });
    const s = await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false, budgetMs: -1 });
    expect(s.status).toBe("ok");
    expect(api.calls.every((c) => c.operation === OPS.bidListServc)).toBe(true);
    expect(tables.bids.has("R26BK90000101-000")).toBe(true);
    expect(s.steps[0].warnings.join(" ")).toContain("시간 예산");
  });

  it("sends no request after the deadline and closes its run rows", async () => {
    const { db, tables } = memoryDb();
    const api = scriptedApi({ registered: [ITEM_NEGOTIATION] });
    const s = await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false, deadlineMs: -1 });
    expect(api.calls).toHaveLength(0);
    expect(s.status).toBe("error");
    expect([...tables.collection_runs.values()].map((r) => r.status)).toEqual(["error", "error"]);
    expect(String(s.steps[0].error)).toContain("시간 예산");
  });

  it("closes run rows a killed run left running", async () => {
    const { db, tables } = memoryDb();
    const old = new Date(Date.now() - 15 * 60_000).toISOString();
    const recent = new Date(Date.now() - 2 * 60_000).toISOString();
    tables.collection_runs.set("90", { id: 90, job: "collect", track: "bids-registered", status: "running", started_at: old });
    tables.collection_runs.set("91", { id: 91, job: "extract", track: null, status: "running", started_at: old });
    tables.collection_runs.set("92", { id: 92, job: "collect", track: "bids-changed", status: "running", started_at: recent });
    const s = await runCollect({ now: NOW, client: scriptedApi({ registered: [ITEM_NEGOTIATION] }), db, log: () => {}, includePrespecs: false });
    expect(tables.collection_runs.get("90")).toMatchObject({ status: "error", error: "시간 초과로 중단됨" });
    expect(tables.collection_runs.get("91")?.status).toBe("running"); // another job's row
    // A run started 2 minutes ago may still be going: this run skips.
    expect(s.status).toBe("skipped");
  });
});

describe("runCollect: another run in progress (0004 unique index on running rows)", () => {
  const otherRun = (track: string): Row => ({ id: 500, job: "collect", track, status: "running", started_at: new Date(Date.now() - 60_000).toISOString() });

  it("skips without a trace when its first running row collides, even when forced", async () => {
    const { db, tables } = memoryDb();
    tables.collection_runs.set("500", otherRun("bids-registered"));
    const lines: string[] = [];
    const api = scriptedApi({ registered: [ITEM_NEGOTIATION] });
    const s = await runCollect({ now: NOW, client: api, db, log: (l) => lines.push(l), includePrespecs: false, force: true });
    expect(s).toMatchObject({ status: "skipped", reason: RUN_IN_PROGRESS_REASON });
    expect([...tables.collection_runs.keys()]).toEqual(["500"]);
    expect(tables.collection_runs.get("500")?.status).toBe("running");
    expect(api.calls).toHaveLength(0);
    expect(tables.bids.size).toBe(0);
    expect(lines.join("\n")).toContain("another collect run is in progress");
  });

  it("removes its own first row when the second one collides", async () => {
    const { db, tables } = memoryDb();
    tables.collection_runs.set("500", otherRun("bids-changed"));
    const s = await runCollect({ now: NOW, client: scriptedApi({ registered: [ITEM_NEGOTIATION] }), db, log: () => {}, includePrespecs: false, force: true });
    expect(s.status).toBe("skipped");
    expect([...tables.collection_runs.keys()]).toEqual(["500"]);
  });

  it("skips only the 사전규격 step another run is in", async () => {
    const { db, tables } = memoryDb();
    tables.collection_runs.set("500", otherRun("prespecs-registered"));
    const s = await runCollect({ now: NOW, client: fakeApi(), db, log: () => {}, force: true });
    expect(s.status).toBe("ok");
    expect(s.steps.map((st) => [st.name, st.status])).toEqual([
      ["bids-registered", "ok"],
      ["bids-changed", "ok"],
      ["prespecs-registered", "skipped"],
      ["prespecs-changed", "ok"],
    ]);
    expect(tables.collection_runs.get("500")?.status).toBe("running");
  });

  it("relies on the recent-run check on a database without the index (pre-0004)", async () => {
    const { db, tables } = memoryDb({ withoutMigration0004: true });
    tables.collection_runs.set("500", otherRun("bids-registered"));
    const s = await runCollect({ now: NOW, client: scriptedApi({ registered: [ITEM_NEGOTIATION] }), db, log: () => {}, includePrespecs: false });
    expect(s.status).toBe("skipped");
    expect(s.reason).toContain("최근 20분");
    // Without the index a forced run's insert succeeds next to the other running row.
    const forced = await runCollect({ now: NOW, client: scriptedApi({ registered: [ITEM_NEGOTIATION] }), db, log: () => {}, includePrespecs: false, force: true });
    expect(forced.status).toBe("ok");
    expect([...tables.collection_runs.values()].filter((r) => r.track === "bids-registered")).toHaveLength(2);
  });
});

describe("runCollect: notices fetched but none usable", () => {
  it("warns when no fetched row can be read (field names do not match), whatever the day", async () => {
    const { db, tables } = memoryDb();
    const items = Array.from({ length: 200 }, (_, i) => {
      const { bidNtceNm, ...rest } = ITEM_NEGOTIATION;
      return { ...rest, bidNtceNo: `R26BK9${String(i).padStart(7, "0")}`, bidNtceNmX: bidNtceNm } as G2bItem;
    });
    const sunday = new Date("2026-11-29T05:35:00Z");
    for (const now of [NOW, sunday]) {
      const s = await runCollect({ now, client: scriptedApi({ registered: items, license: LICENSE_ROWS, region: REGION_ROWS }), db, log: () => {}, includePrespecs: false, force: true });
      expect(s.status).toBe("warning");
      expect(s.steps[0]).toMatchObject({ status: "warning", fetched: 200, kept: 0, warnings: [UNREADABLE_NOTICES_WARNING] });
    }
    const run = [...tables.collection_runs.values()].find((r) => r.track === "bids-registered")!;
    expect(run).toMatchObject({ status: "warning", fetched: 200, kept: 0, error: `경고: ${UNREADABLE_NOTICES_WARNING}` });
    expect(tables.bids.size).toBe(0);
  });

  it("warns when notices are read but none is SW over weekday business hours", async () => {
    const { db, tables } = memoryDb();
    const notSw = Array.from({ length: 30 }, (_, i) => ({ ...ITEM_NOT_SW, bidNtceNo: `R26BK8${String(i).padStart(7, "0")}` }));
    const s = await runCollect({ now: NOW, client: scriptedApi({ registered: notSw, license: LICENSE_ROWS, region: REGION_ROWS }), db, log: () => {}, includePrespecs: false });
    expect(s.status).toBe("warning");
    expect(s.steps[0]).toMatchObject({ status: "warning", fetched: 30, kept: 0, warnings: [NO_SW_NOTICE_WARNING] });
    const run = [...tables.collection_runs.values()].find((r) => r.track === "bids-registered")!;
    expect(run.error).toBe(`경고: ${NO_SW_NOTICE_WARNING}`);
    expect(NO_SW_NOTICE_WARNING).not.toBe(UNREADABLE_NOTICES_WARNING);
    expect(NO_SW_NOTICE_WARNING).not.toBe(ZERO_NOTICE_WARNING);

    // Over a weekend no SW notice is normal.
    const monday = new Date("2026-11-29T22:10:00Z");
    const weekend = await runCollect({ now: monday, client: scriptedApi({ registered: notSw }), db: memoryDb().db, log: () => {}, includePrespecs: false });
    expect(weekend.status).toBe("ok");
  });
});

describe("runCollect: a weekday with no registered notices", () => {
  it("records a warning and reports it (status warning)", async () => {
    const { db, tables } = memoryDb();
    const s = await runCollect({ now: NOW, client: scriptedApi({ changed: [ITEM_QUALIFICATION_CHANGED] }), db, log: () => {}, includePrespecs: false });
    expect(s.status).toBe("warning");
    expect(s.steps[0]).toMatchObject({ name: "bids-registered", status: "warning", fetched: 0 });
    const run = [...tables.collection_runs.values()].find((r) => r.track === "bids-registered")!;
    expect(run).toMatchObject({ status: "warning", error: `경고: ${ZERO_NOTICE_WARNING}` });
  });

  it("stays ok over a weekend", async () => {
    const { db } = memoryDb();
    // Monday 07:10 KST: the 48 h window is Saturday and Sunday.
    const monday = new Date("2026-11-29T22:10:00Z");
    const s = await runCollect({ now: monday, client: scriptedApi({}), db, log: () => {}, includePrespecs: false });
    expect(s.status).toBe("ok");
    expect(s.steps[0].status).toBe("ok");
  });

  it("writes 'ok' with the note when the database predates the 'warning' status (0004)", async () => {
    const { db, tables } = memoryDb({ withoutMigration0004: true });
    const lines: string[] = [];
    const s = await runCollect({ now: NOW, client: scriptedApi({}), db, log: (l) => lines.push(l), includePrespecs: false });
    expect(s.status).toBe("warning");
    const run = [...tables.collection_runs.values()].find((r) => r.track === "bids-registered")!;
    expect(run).toMatchObject({ status: "ok", error: `경고: ${ZERO_NOTICE_WARNING}` });
    expect(s.pruned).toBeNull();
    expect(lines.join("\n")).toContain("0004_feed_jobs_limits.sql");
  });
});

describe("runCollect: pruning raw payloads", () => {
  it("prunes once per KST day, from 07:00", async () => {
    const { db, rpcs } = memoryDb();
    const early = new Date("2026-11-30T21:30:00Z"); // 06:30 KST on 12-01
    const a = await runCollect({ now: early, client: scriptedApi({ registered: [ITEM_NEGOTIATION] }), db, log: () => {}, includePrespecs: false, force: true });
    expect(a.pruned).toBeNull();
    const later = new Date("2026-11-30T22:15:00Z"); // 07:15 KST
    const b = await runCollect({ now: later, client: scriptedApi({ registered: [ITEM_NEGOTIATION] }), db, log: () => {}, includePrespecs: false, force: true });
    const c = await runCollect({ now: new Date("2026-12-01T03:15:00Z"), client: scriptedApi({ registered: [ITEM_NEGOTIATION] }), db, log: () => {}, includePrespecs: false, force: true });
    expect([b.pruned, c.pruned]).toEqual([3, null]);
    expect(rpcs).toEqual([{ fn: "prune_closed_raw", args: { p_days: 90 } }]);
  });
});

describe("runCollect: 기초금액", () => {
  const stored = (no: string, extra: Row = {}): Row => ({
    id: `${no}-000`,
    bid_no: no,
    bid_ord: "000",
    title: "정보시스템 유지관리 용역",
    is_sw: true,
    method: "qualification",
    notice_kind: "등록공고",
    close_at: "2026-12-10T01:00:00.000Z",
    base_price: null,
    requirements_status: "extracted",
    requirements: [],
    raw: { item: {}, licenseLimit: null, region: null },
    attachments: [],
    keywords: [],
    scope: [],
    updated_at: "2026-11-25T00:00:00.000Z",
    ...extra,
  });

  it("stores the 기초금액 of open 적격심사 SW notices that have none, and leaves updated_at alone", async () => {
    const { db, tables } = memoryDb();
    for (const row of [
      stored("R26BK00000001"),
      stored("R26BK00000002"), // not published yet
      stored("R26BK00000003", { method: "negotiation" }),
      stored("R26BK00000004", { close_at: "2026-11-29T01:00:00.000Z" }), // closed
      stored("R26BK00000005", { base_price: 123_000_000 }),
      stored("R26BK00000006", { is_sw: false }),
    ])
      tables.bids.set(String(row.id), row);
    // A 변경 (001) of 0007: only the latest 차수 is asked about, and the 000 row's amount is not taken for it.
    tables.bids.set("R26BK00000007-000", stored("R26BK00000007"));
    tables.bids.set("R26BK00000007-001", stored("R26BK00000007", { id: "R26BK00000007-001", bid_ord: "001" }));

    const basis: G2bItem[] = [
      { bidNtceNo: "R26BK00000001", bidNtceOrd: "000", bssamt: "88000000", rsrvtnPrceRngBgnRate: "-2", rsrvtnPrceRngEndRate: "+2" },
      { bidNtceNo: "R26BK00000003", bidNtceOrd: "000", bssamt: "50000000" },
      { bidNtceNo: "R26BK00000007", bidNtceOrd: "000", bssamt: "70000000" },
      { bidNtceNo: "R26BK00000007", bidNtceOrd: "001", bssamt: "71500000" },
    ];
    const api = scriptedApi({ registered: [ITEM_NEGOTIATION], basis });
    const s = await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });

    expect(s.lookups.basePrice).toBe("per-notice");
    expect(s.basePricesFilled).toBe(2);
    expect(tables.bids.get("R26BK00000001-000")!.base_price).toBe(88_000_000);
    expect(tables.bids.get("R26BK00000001-000")!.updated_at).toBe("2026-11-25T00:00:00.000Z");
    expect(tables.bids.get("R26BK00000002-000")!.base_price).toBeNull();
    expect(tables.bids.get("R26BK00000003-000")!.base_price).toBeNull();
    expect(tables.bids.get("R26BK00000005-000")!.base_price).toBe(123_000_000);
    expect(tables.bids.get("R26BK00000007-001")!.base_price).toBe(71_500_000);
    expect(tables.bids.get("R26BK00000007-000")!.base_price).toBeNull();

    const asked = api.calls.filter((c) => c.operation === OPS.bidBasisAmountServc);
    expect(asked.map((c) => c.params.bidNtceNo).sort()).toEqual(["R26BK00000001", "R26BK00000002", "R26BK00000007"]);
    expect(asked.every((c) => c.params.inqryDiv === INQRY_DIV.byNumber && c.params.bidNtceOrd === undefined)).toBe(true);
  });

  it("stops asking after a quota error and keeps the notice list", async () => {
    const { db, tables } = memoryDb();
    for (let i = 1; i <= 8; i++) {
      const row = stored(`R26BK0000010${i}`);
      tables.bids.set(String(row.id), row);
    }
    const api = scriptedApi({
      registered: [ITEM_NEGOTIATION],
      fail: (operation) => (operation === OPS.bidBasisAmountServc ? new G2bQuotaError("22") : null),
    });
    const s = await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });
    expect(s.status).toBe("ok");
    expect(s.lookups.basePrice).toBe("failed");
    expect(s.basePricesFilled).toBe(0);
    // At most one request per worker before the stop is seen.
    expect(api.calls.filter((c) => c.operation === OPS.bidBasisAmountServc).length).toBeLessThanOrEqual(4);
  });
});

describe("runCollect: attachments added after the notice", () => {
  const licenseReq = { id: "license", title: "업종(면허) 제한", rule: { type: "license", anyOf: ["1468"] }, source: { kind: "api", label: "면허제한정보", quote: "소프트웨어사업자/1468" } };
  /** Posted before the 48 h window, stored without attachments, extraction given up. */
  const stored = (no: string, extra: Row = {}): Row => ({
    id: `${no}-000`,
    bid_no: no,
    bid_ord: "000",
    title: "정보시스템 유지관리 용역",
    is_sw: true,
    method: "other",
    notice_kind: "재공고",
    close_at: "2026-12-10T01:00:00.000Z",
    base_price: null,
    requirements_status: "failed",
    requirements: [licenseReq],
    extraction_meta: { attempts: 3, gave_up: true },
    raw: { item: {}, licenseLimit: [], region: [] },
    attachments: [],
    keywords: [],
    scope: [],
    updated_at: "2026-11-25T00:00:00.000Z",
    ...extra,
  });
  const item = (no: string, files: Row = {}): G2bItem =>
    ({ bidNtceNo: no, bidNtceOrd: "000", ntceKindNm: "재공고", bidNtceDt: "2026-11-20 10:00:00", bidNtceNm: "정보시스템 유지관리 용역", ntceInsttNm: "국가기관", bidMethdNm: "전자시담", bidClseDt: "2026-12-10 10:00:00", ...files }) as G2bItem;
  const FILE = { ntceSpecDocUrl1: "https://www.g2b.go.kr/fs/fsc/fsca/fileUpload.do?fileSeq=LATE", ntceSpecFileNm1: "공고문.hwpx" };
  const lateCalls = (api: { calls: { operation: string; params: QueryParams }[] }) =>
    api.calls.filter((c) => c.operation === OPS.bidListServc && c.params.inqryDiv === INQRY_DIV.byNumber).map((c) => c.params.bidNtceNo);

  it("queues an older open notice for extraction once it has files, and leaves the others alone", async () => {
    const { db, tables } = memoryDb();
    for (const row of [
      stored("R26BK00000001"),
      stored("R26BK00000002", { requirements_status: "unsupported" }), // still no files
      stored("R26BK00000003", { close_at: "2026-11-29T01:00:00.000Z" }), // closed
      stored("R26BK00000004", { attachments: [{ name: "a.7z", url: "https://www.g2b.go.kr/a" }] }), // had files
      stored("R26BK00000005", { notice_kind: "취소공고" }),
      stored("R26BK00000006", { is_sw: false }),
    ])
      tables.bids.set(String(row.id), row);
    const api = scriptedApi({ registered: [ITEM_NEGOTIATION], byNo: [item("R26BK00000001", FILE), item("R26BK00000002")] });
    const s = await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });

    expect(lateCalls(api).sort()).toEqual(["R26BK00000001", "R26BK00000002"]);
    expect([s.status, s.lookups.lateAttachments, s.lateAttachmentsFound]).toEqual(["ok", "per-notice", 1]);
    const found = tables.bids.get("R26BK00000001-000")!;
    expect(found.requirements_status).toBe("api_only");
    expect(found.attachments).toEqual([{ name: "공고문.hwpx", url: FILE.ntceSpecDocUrl1 }]);
    expect(found.is_sw).toBe(true);
    expect((found.requirements as Row[]).map((r) => r.id)).toEqual(["license"]); // API items carried over
    expect(found.updated_at).not.toBe("2026-11-25T00:00:00.000Z");
    const waiting = tables.bids.get("R26BK00000002-000")!;
    expect([waiting.requirements_status, waiting.updated_at]).toEqual(["unsupported", "2026-11-25T00:00:00.000Z"]);
  });

  it("does not ask about a notice this run's lists returned", async () => {
    const { db, tables } = memoryDb();
    tables.bids.set("R26BK00000001-000", stored("R26BK00000001"));
    const api = scriptedApi({ registered: [ITEM_NEGOTIATION, item("R26BK00000001")] });
    const s = await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });
    expect(lateCalls(api)).toEqual([]);
    expect(s.lookups.lateAttachments).toBe("skipped");
  });

  it("asks at most the cap, and stops after a quota error without failing the run", async () => {
    const { db, tables } = memoryDb();
    for (let i = 0; i < LATE_ATTACHMENT_LOOKUP_CAP + 5; i++) {
      const row = stored(`R26BK0001${String(i).padStart(4, "0")}`);
      tables.bids.set(String(row.id), row);
    }
    const capped = scriptedApi({ registered: [ITEM_NEGOTIATION] });
    await runCollect({ now: NOW, client: capped, db, log: () => {}, includePrespecs: false, force: true });
    expect(lateCalls(capped)).toHaveLength(LATE_ATTACHMENT_LOOKUP_CAP);

    const quota = scriptedApi({
      registered: [ITEM_NEGOTIATION],
      fail: (operation, params) => (operation === OPS.bidListServc && params.inqryDiv === INQRY_DIV.byNumber ? new G2bQuotaError("22") : null),
    });
    const s = await runCollect({ now: NOW, client: quota, db, log: () => {}, includePrespecs: false, force: true });
    expect([s.status, s.lookups.lateAttachments, s.lateAttachmentsFound]).toEqual(["ok", "failed", 0]);
    expect(lateCalls(quota).length).toBeLessThanOrEqual(4);
  });

  it("stops after a rate limit the client could not wait out, and the run stays ok", async () => {
    const { db, tables } = memoryDb();
    for (let i = 0; i < 12; i++) {
      const row = stored(`R26BK0002${String(i).padStart(4, "0")}`);
      tables.bids.set(String(row.id), row);
    }
    const api = scriptedApi({
      registered: [ITEM_NEGOTIATION],
      fail: (operation, params) => (operation === OPS.bidListServc && params.inqryDiv === INQRY_DIV.byNumber ? new G2bError("throttle", "HTTP 429") : null),
    });
    const s = await runCollect({ now: NOW, client: api, db, log: () => {}, includePrespecs: false });
    expect([s.status, s.lookups.lateAttachments]).toEqual(["ok", "failed"]);
    expect(lateCalls(api).length).toBeLessThanOrEqual(4);
  });
});
