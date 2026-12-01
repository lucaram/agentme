import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/middleware", () => ({ updateSession: vi.fn() }));

describe("sign-in guard", () => {
  it("leaves the agent-to-agent APIs public (A2A and the UCP catalogue), and guards the app", async () => {
    const { config } = await import("@/proxy");
    const guarded = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path);
    expect(guarded("/api/ucp/trattoria/.well-known/ucp")).toBe(false);
    expect(guarded("/api/ucp/trattoria/catalog/search")).toBe(false);
    expect(guarded("/api/a2a/trattoria")).toBe(false);
    expect(guarded("/api/stripe/webhook")).toBe(false);
    expect(guarded("/business")).toBe(true);
    expect(guarded("/chats")).toBe(true);
  });
});
