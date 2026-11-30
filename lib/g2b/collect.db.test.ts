// runCollect against an in-memory stand-in for the supabase-js query builder,
// to exercise the database path (reads, upserts, run rows, links) without a server.

import { describe, expect, it } from "vitest";
import type { AdminClient } from "../supabase/admin";
import type { G2bClient, ListResult, QueryParams } from "./client";
import { runCollect } from "./collect";
import type { G2bItem } from "./envelope";
import { OPS, type ServiceSpec } from "./spec";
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

function memoryDb() {
  const tables: { [t: string]: Map<string, Row> } = { bids: new Map(), prespecs: new Map(), collection_runs: new Map() };
  const writes: { table: string; op: string; payload: unknown }[] = [];
  let seq = 0;
  const now = () => new Date().toISOString();

  function exec(table: string, op: string, payload: unknown, filters: Filter[], single: boolean) {
    const t = tables[table];
    const match = () => [...t.values()].filter((r) => filters.every((f) => f(r)));
    if (op !== "select") writes.push({ table, op, payload });
    if (op === "select") return { data: match(), error: null };
    if (op === "insert") {
      const row: Row = { id: ++seq, started_at: now(), fetched: 0, kept: 0, upserted: 0, ...(payload as Row) };
      t.set(String(row.id), row);
      return { data: single ? row : [row], error: null };
    }
    if (op === "upsert") {
      for (const p of payload as Row[]) {
        const prev = t.get(String(p.id));
        t.set(String(p.id), { collected_at: prev?.collected_at ?? now(), ...(prev ?? {}), ...p });
      }
      return { data: null, error: null };
    }
    if (op === "update") {
      for (const r of match()) Object.assign(r, payload);
      return { data: null, error: null };
    }
    throw new Error(`op ${op}`);
  }

  const db = {
    from(table: string) {
      let op = "select";
      let payload: unknown = null;
      let single = false;
      const filters: Filter[] = [];
      const b = {
        select: () => b,
        insert: (p: unknown) => ((op = "insert"), (payload = p), b),
        upsert: (p: unknown) => ((op = "upsert"), (payload = p), b),
        update: (p: unknown) => ((op = "update"), (payload = p), b),
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
        in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), b),
        gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), b),
        limit: () => b,
        single: () => ((single = true), b),
        then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
          try {
            resolve(exec(table, op, payload, filters, single));
          } catch (e) {
            reject(e);
          }
        },
      };
      return b;
    },
  };
  return { db: db as unknown as AdminClient, tables, writes };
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
    for (const w of writes.filter((x) => x.op === "upsert")) {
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

    // The extraction job reads the attachments …
    const row = bids.get("R26BK90000101-000")!;
    Object.assign(row, { requirements_status: "extracted", summary: "요약", requirements: [{ id: "x", title: "x", rule: { type: "manual", reason: "r" }, source: { kind: "attachment", label: "l", quote: "q" } }] });

    // … and the next run (forced: within the recent-run window) keeps it.
    const second = await runCollect({ now: NOW, client: fakeApi(), db, log: () => {}, force: true });
    expect(second.steps[0].preserved).toBe(1);
    expect(bids.get("R26BK90000101-000")).toMatchObject({ requirements_status: "extracted", summary: "요약" });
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
