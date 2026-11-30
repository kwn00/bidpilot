import { beforeEach, describe, expect, it, vi } from "vitest";
import { demoProfile } from "../demo";
import { fakeSupabase, type FakeCall, type FakeResult } from "../supabase/fake";

const createClient = vi.fn();
const revalidatePath = vi.fn();
vi.mock("../supabase/server", () => ({ createClient: () => createClient() }));
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const watchedFromAnySource = vi.fn();
vi.mock("./index", () => ({ watchedFromAnySource: (ids: string[]) => watchedFromAnySource(ids) }));

const { loadWatchedBids, saveProfile, toggleWatch } = await import("./actions");

const USER = { id: "11111111-1111-4111-8111-111111111111", email: "a@example.com" };

beforeEach(() => {
  createClient.mockReset();
  revalidatePath.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("saveProfile", () => {
  it("asks visitors and demo mode to sign in", async () => {
    createClient.mockResolvedValue(null);
    expect(await saveProfile(demoProfile())).toEqual({ ok: false, error: "로그인하면 저장할 수 있어요." });
    createClient.mockResolvedValue(fakeSupabase({ user: null }).client);
    expect(await saveProfile(demoProfile())).toEqual({ ok: false, error: "로그인하면 저장할 수 있어요." });
  });

  it("reports an expired session differently from a visitor", async () => {
    const fake = fakeSupabase({ userError: { __isAuthError: true, name: "AuthApiError", code: "session_not_found", status: 403 } });
    createClient.mockResolvedValue(fake.client);
    const r = await saveProfile(demoProfile());
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/로그인이 만료/);
  });

  it("validates before writing", async () => {
    const fake = fakeSupabase({ user: USER });
    createClient.mockResolvedValue(fake.client);
    const r = await saveProfile({ ...demoProfile(), amountMin: 10, amountMax: 1 });
    expect(r.ok).toBe(false);
    expect(fake.calls).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("upserts the viewer's own row and revalidates the layout", async () => {
    const fake = fakeSupabase({ user: USER, handle: () => ({ data: null, error: null }) });
    createClient.mockResolvedValue(fake.client);
    const p = { ...demoProfile(), companyName: "  우리 회사 " };
    expect(await saveProfile(p)).toEqual({ ok: true });
    const call = fake.calls[0]!;
    expect(call).toMatchObject({ table: "profiles", op: "upsert", options: { onConflict: "user_id" } });
    const values = call.values as { user_id: string; profile: { companyName: string } };
    expect(values.user_id).toBe(USER.id);
    expect(values.profile.companyName).toBe("우리 회사");
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("hides database errors behind a Korean message", async () => {
    const fake = fakeSupabase({ user: USER, handle: () => ({ data: null, error: { code: "23514", message: "check violation" } }) });
    createClient.mockResolvedValue(fake.client);
    expect(await saveProfile(demoProfile())).toEqual({ ok: false, error: "프로필을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요." });
  });
});

describe("toggleWatch", () => {
  const run = async (handle: (c: FakeCall) => FakeResult, bidId = "R26BK00012345-000") => {
    const fake = fakeSupabase({ user: USER, handle });
    createClient.mockResolvedValue(fake.client);
    return { result: await toggleWatch(bidId), calls: fake.calls };
  };

  it("removes a watched notice", async () => {
    const { result, calls } = await run(() => ({ data: [{ bid_id: "x" }], error: null }));
    expect(result).toEqual({ ok: true, watching: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ table: "watchlist", op: "delete" });
    expect(calls[0]!.filters).toEqual(
      expect.arrayContaining([
        ["eq", "user_id", USER.id],
        ["eq", "bid_id", "R26BK00012345-000"],
      ]),
    );
  });

  it("adds an unwatched notice", async () => {
    const { result, calls } = await run((c) => ({ data: c.op === "delete" ? [] : null, error: null }));
    expect(result).toEqual({ ok: true, watching: true });
    expect(calls[1]).toMatchObject({ op: "insert", values: { user_id: USER.id, bid_id: "R26BK00012345-000" } });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("treats a concurrent insert as watching and an unknown notice as an error", async () => {
    const dup = await run((c) => (c.op === "delete" ? { data: [], error: null } : { data: null, error: { code: "23505", message: "dup" } }));
    expect(dup.result).toEqual({ ok: true, watching: true });
    const fk = await run((c) => (c.op === "delete" ? { data: [], error: null } : { data: null, error: { code: "23503", message: "fk" } }));
    expect(fk.result.ok).toBe(false);
  });

  it("explains that demo notices cannot be saved to an account, without querying", async () => {
    const { result, calls } = await run(() => ({ data: [], error: null }), "b01");
    expect(result).toEqual({ ok: false, error: expect.stringContaining("가상 데이터 공고") });
    expect(calls).toEqual([]);
  });

  it("rejects malformed ids without querying", async () => {
    for (const bad of ["", "../x", "a b", "x".repeat(101), 42 as unknown as string]) {
      const { result, calls } = await run(() => ({ data: [], error: null }), bad);
      expect(result.ok).toBe(false);
      expect(calls).toEqual([]);
    }
  });
});

describe("loadWatchedBids", () => {
  beforeEach(() => {
    watchedFromAnySource.mockReset();
  });

  it("looks up well-formed, unique ids only", async () => {
    watchedFromAnySource.mockResolvedValue([{ id: "b01", state: "open", bid: null }]);
    const r = await loadWatchedBids(["b01", "b01", "../x", 3, "R26BK00012345-000"]);
    expect(r).toEqual({ ok: true, items: [{ id: "b01", state: "open", bid: null }] });
    expect(watchedFromAnySource).toHaveBeenCalledWith(["b01", "R26BK00012345-000"]);
    expect(await loadWatchedBids([])).toEqual({ ok: true, items: [] });
  });

  it("answers in Korean for bad input and read failures", async () => {
    expect(await loadWatchedBids("b01")).toMatchObject({ ok: false });
    watchedFromAnySource.mockRejectedValue(new Error("db down"));
    const r = await loadWatchedBids(["b01"]);
    expect(r).toEqual({ ok: false, error: "관심 공고를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요." });
  });
});
