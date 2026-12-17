// Test helper for lib/data: an in-memory stand-in for the supabase-js query
// builder that, unlike lib/supabase/fake.ts, evaluates the filters the data
// layer uses (eq, gte, in, or, order, limit, range) and behaves like PostgREST on
// a Supabase project in two ways that matter for the lists:
// - "Max rows": no response holds more than `maxRows` rows (1,000 by default,
//   as on Supabase), whatever limit or range was asked for;
// - `select(cols, { count: "exact" })` reports how many rows matched, which
//   PostgREST sends in Content-Range and Max rows does not cap.
// Selected columns may be `alias:column->key` (a jsonb field), as PostgREST allows.
// A table that is not given answers like a relation the migrations have not
// created yet (PGRST205). Not used by the app.

type Row = { [column: string]: unknown };

export interface PgCall {
  table: string;
  columns: string;
  count?: string;
  filters: [string, ...unknown[]][];
  /** Rows in the response, after Max rows. */
  returned: number;
}

const ISO = /^\d{4}-\d{2}-\d{2}T/;

/** One selected column: `col`, or `alias:col->key` (a jsonb field, null when absent). */
function pick(r: Row, c: string): [string, unknown] {
  const path = c.match(/^(\w+):(\w+)->(\w+)$/);
  if (!path) return [c, r[c] ?? null];
  const obj = r[path[2]!];
  const v = obj && typeof obj === "object" && !Array.isArray(obj) ? (obj as Row)[path[3]!] : undefined;
  return [path[1]!, v ?? null];
}

function compare(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string" && ISO.test(a) && ISO.test(b)) return Date.parse(a) - Date.parse(b);
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/** PostgREST `like`: `*` (or `%`) matches any run of characters. */
function like(value: unknown, pattern: string): boolean {
  if (typeof value !== "string") return false;
  const re = pattern
    .split(/[*%]/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${re}$`, "s").test(value);
}

/**
 * One `column.op.value` condition of an `or()` filter, with an optional
 * `not.`. Supports is (null/true/false), eq and like; SQL's three-valued logic
 * is followed, so `not.like` is never true for a null.
 */
function condition(text: string): (r: Row) => boolean {
  const [column, ...rest] = text.split(".");
  const negate = rest[0] === "not";
  const [op, ...valueParts] = negate ? rest.slice(1) : rest;
  const value = valueParts.join(".");
  if (!column || !op) throw new Error(`fakePostgrest: unsupported or() condition ${text}`);
  return (r) => {
    const v = r[column!];
    if (op === "is") {
      const is = value === "null" ? v == null : value === "true" ? v === true : value === "false" ? v === false : false;
      return negate ? !is : is;
    }
    if (v == null) return false;
    let hit: boolean;
    if (op === "eq") hit = String(v) === value;
    else if (op === "like") hit = like(v, value);
    else throw new Error(`fakePostgrest: unsupported or() operator ${op}`);
    return negate ? !hit : hit;
  };
}

export function fakePostgrest(opts: {
  tables: { [table: string]: Row[] };
  maxRows?: number;
  /** Tables that answer with this error instead (e.g. a statement timeout). */
  errors?: { [table: string]: { code?: string; message: string } };
}) {
  const maxRows = opts.maxRows ?? 1000;
  const calls: PgCall[] = [];

  function from(table: string) {
    const call: PgCall = { table, columns: "*", filters: [], returned: 0 };
    let offset = 0;
    let limit: number | null = null;
    let single = false;
    const tests: ((r: Row) => boolean)[] = [];
    const orders: { column: string; ascending: boolean }[] = [];

    const run = () => {
      calls.push(call);
      const failure = opts.errors?.[table];
      if (failure) return { data: null, error: failure, count: null };
      const rows = opts.tables[table];
      if (!rows) {
        return { data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` }, count: null };
      }
      const matched = rows.filter((r) => tests.every((t) => t(r)));
      matched.sort((x, y) => {
        for (const o of orders) {
          const xv = x[o.column];
          const yv = y[o.column];
          // PostgREST's default: ascending puts nulls last.
          if (xv == null || yv == null) {
            if (xv == null && yv == null) continue;
            return (xv == null ? 1 : -1) * (o.ascending ? 1 : -1);
          }
          const c = compare(xv, yv);
          if (c !== 0) return o.ascending ? c : -c;
        }
        return 0;
      });
      const take = Math.min(limit ?? maxRows, maxRows);
      const page = matched.slice(offset, offset + take);
      const cols = call.columns === "*" ? null : call.columns.split(",").map((c) => c.trim());
      const data = page.map((r) => (cols ? Object.fromEntries(cols.map((c) => pick(r, c))) : { ...r }));
      call.returned = data.length;
      const count = call.count ? matched.length : null;
      if (single) return { data: data[0] ?? null, error: null, count };
      return { data, error: null, count };
    };

    const b = {
      select(columns = "*", options?: { count?: string }) {
        call.columns = columns;
        if (options?.count) call.count = options.count;
        return b;
      },
      eq(column: string, value: unknown) {
        call.filters.push(["eq", column, value]);
        tests.push((r) => r[column] === value);
        return b;
      },
      gte(column: string, value: unknown) {
        call.filters.push(["gte", column, value]);
        tests.push((r) => r[column] != null && compare(r[column], value) >= 0);
        return b;
      },
      in(column: string, values: unknown[]) {
        call.filters.push(["in", column, values]);
        tests.push((r) => values.includes(r[column]));
        return b;
      },
      /** Flat lists only (`a.is.null,a.not.like.*x*`); no nested and()/or(). */
      or(expr: string) {
        call.filters.push(["or", expr]);
        const any = expr.split(",").map(condition);
        tests.push((r) => any.some((t) => t(r)));
        return b;
      },
      order(column: string, o: { ascending?: boolean } = {}) {
        call.filters.push(["order", column, o]);
        orders.push({ column, ascending: o.ascending !== false });
        return b;
      },
      limit(n: number) {
        call.filters.push(["limit", n]);
        limit = n;
        return b;
      },
      range(first: number, last: number) {
        call.filters.push(["range", first, last]);
        offset = first;
        limit = last - first + 1;
        return b;
      },
      maybeSingle() {
        single = true;
        return b;
      },
      then<T, E = never>(resolve: (r: ReturnType<typeof run>) => T, reject?: (e: unknown) => E) {
        return Promise.resolve().then(run).then(resolve, reject);
      },
    };
    return b;
  }

  const client = {
    from,
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "not found" } }),
    auth: { getUser: async () => ({ data: { user: null }, error: { name: "AuthSessionMissingError", __isAuthError: true, status: 400 } }) },
  };
  return { client, calls };
}
