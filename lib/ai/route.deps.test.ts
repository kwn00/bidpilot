import { beforeEach, describe, expect, it, vi } from "vitest";
import { isNewAccount } from "./usage";

// The production wiring of the AI routes: who the call is counted for. The
// account's age decides its daily limit (usage.ts), and a user without
// created_at counts as new, so dropping it here would hold every account to
// the new-account limit.

const createClient = vi.fn();
vi.mock("../supabase/server", () => ({ createClient: () => createClient() }));
vi.mock("../data", () => ({ getLiveSource: async () => null }));

const { defaultDeps } = await import("./route");

const authReturning = (result: { data: { user: unknown }; error: unknown }) => ({ auth: { getUser: async () => result } });

beforeEach(() => createClient.mockReset());

describe("defaultDeps().user", () => {
  it("passes Auth's id and created_at on, so the account's age can be told", async () => {
    createClient.mockResolvedValue(
      authReturning({ data: { user: { id: "user-1", created_at: "2025-01-01T00:00:00Z", email: "a@example.com" } }, error: null }),
    );
    const user = await (await defaultDeps()).user();
    expect(user).toEqual({ id: "user-1", createdAt: "2025-01-01T00:00:00Z" });
    expect(isNewAccount(user!.createdAt, new Date("2026-11-30T03:00:00Z"))).toBe(false);
  });

  it("is null without Supabase, a session or a verified user", async () => {
    createClient.mockResolvedValue(null);
    expect(await (await defaultDeps()).user()).toBeNull();
    createClient.mockResolvedValue(authReturning({ data: { user: null }, error: { name: "AuthSessionMissingError" } }));
    expect(await (await defaultDeps()).user()).toBeNull();
    createClient.mockResolvedValue(authReturning({ data: { user: { id: "user-1", created_at: "2025-01-01T00:00:00Z" } }, error: { name: "AuthApiError" } }));
    expect(await (await defaultDeps()).user()).toBeNull();
  });
});
