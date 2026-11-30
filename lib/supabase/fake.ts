// A tiny stand-in for the supabase-js client, for unit tests of code that
// queries through lib/supabase/server.ts. It records each query (table,
// operation, filters, options) and answers from a handler. Not a PostgREST
// emulator: tests assert on the recorded calls and script the answers.

export type FakeError = { code?: string; message: string };
export type FakeResult = { data: unknown; error: FakeError | null };

export interface FakeCall {
  table: string;
  op: "select" | "insert" | "upsert" | "delete" | "update" | "rpc";
  columns?: string;
  values?: unknown;
  options?: unknown;
  filters: [string, ...unknown[]][];
  single: boolean;
}

export interface FakeUser {
  id: string;
  email?: string;
}

export function fakeSupabase(opts: {
  user?: FakeUser | null;
  /** e.g. { name: "AuthSessionMissingError", __isAuthError: true } */
  userError?: object | null;
  handle?: (call: FakeCall) => FakeResult;
}) {
  const calls: FakeCall[] = [];
  const handle = opts.handle ?? (() => ({ data: [], error: null }));

  function builder(call: FakeCall) {
    const b = {
      select(columns?: string) {
        if (call.op === "select" || call.op === "rpc") call.columns = columns;
        else call.columns = columns ?? "*";
        return b;
      },
      insert(values: unknown, options?: unknown) {
        Object.assign(call, { op: "insert", values, options });
        return b;
      },
      upsert(values: unknown, options?: unknown) {
        Object.assign(call, { op: "upsert", values, options });
        return b;
      },
      update(values: unknown) {
        Object.assign(call, { op: "update", values });
        return b;
      },
      delete() {
        call.op = "delete";
        return b;
      },
      eq: (...a: unknown[]) => (call.filters.push(["eq", ...a]), b),
      gte: (...a: unknown[]) => (call.filters.push(["gte", ...a]), b),
      order: (...a: unknown[]) => (call.filters.push(["order", ...a]), b),
      limit: (...a: unknown[]) => (call.filters.push(["limit", ...a]), b),
      maybeSingle() {
        call.single = true;
        return b;
      },
      then<T>(resolve: (r: FakeResult) => T, reject?: (e: unknown) => T) {
        calls.push(call);
        try {
          return Promise.resolve(handle(call)).then(resolve, reject);
        } catch (e) {
          return reject ? Promise.resolve(reject(e)) : Promise.reject(e);
        }
      },
    };
    return b;
  }

  const client = {
    from: (table: string) => builder({ table, op: "select", filters: [], single: false }),
    rpc: (fn: string, args?: unknown) => builder({ table: fn, op: "rpc", values: args, filters: [], single: false }),
    auth: {
      getUser: async () =>
        opts.userError
          ? { data: { user: null }, error: opts.userError }
          : { data: { user: opts.user ?? null }, error: opts.user ? null : { name: "AuthSessionMissingError", __isAuthError: true, status: 400 } },
    },
  };
  return { client, calls };
}
