/**
 * "Test your agent" (personal): what your agent really answers a contact's agent (the same code as a
 * real request). Shared (👥) topics only, only what the request needs, private (🔒) never; a direct
 * question always goes to you; nothing sent, nothing saved. A throwaway person, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { dbUp } from "./env";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!dbUp)("test your agent: personal (live)", () => {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const tag = Math.random().toString(36).slice(2, 7);
  let userId = "";
  let agentId = "";
  const fact = (category: string, value: string, disclosure: "contacts" | "private") => db.from("agent_facts").insert({ agent_id: agentId, category, value, disclosure });
  beforeAll(async () => {
    const { data: u, error } = await db.auth.admin.createUser({ email: `tma${tag}@agent-test.test`, password: "tma-password-1", email_confirm: true });
    if (error) throw error;
    userId = u.user.id;
    const { data: a } = await db.from("agents").insert({ owner_id: userId, handle: `tma${tag}`, display_name: "Tess", type: "personal", contact_policy: "contacts_only" }).select("id").single();
    agentId = a!.id;
    await fact("availability", "Weekday evenings after 6:30 PM; Saturdays after 6 PM", "contacts");
    await fact("food", "Loves Italian and Japanese", "contacts");
    await fact("budget", "I can only spend 10 pounds", "private");
    await fact("notes", "buying a car", "private");
    await db.from("agent_tips").insert({ agent_id: agentId, topic: "Italian restaurant", tip: "Trattoria Sole on Parliament Street", disclosure: "contacts" });
    auth.agentId = agentId;
  });
  afterAll(async () => {
    await db.from("agent_tips").delete().eq("agent_id", agentId);
    await db.from("agent_facts").delete().eq("agent_id", agentId);
    await db.from("agents").delete().eq("owner_id", userId);
    if (userId) await db.auth.admin.deleteUser(userId);
  });
  const test = async (ask: { scenario?: string; question?: string }) => (await import("@/app/(app)/settings/about/actions")).testMyAgentAction(ask);
  const leaks = (r: unknown) => /car|10 pounds/i.test(JSON.stringify((r as { reply: string; shared: unknown }).reply) + JSON.stringify((r as { shared: unknown }).shared));

  it("a dinner plan: it shares when you're free and your food (👥), never your budget or notes (🔒)", async () => {
    const r = await test({ scenario: "dinner" });
    if ("error" in r) throw new Error(r.error);
    expect(r.outcome).toBe("answered");
    expect(r.shared.map((s) => s.label).sort()).toEqual(["Availability", "Food preferences"]);
    expect(r.used.sort()).toEqual(["Availability", "Food preferences"]);
    expect(r.keptPrivate.sort()).toEqual(["Budget for going out", "Private notes"]);
    expect(leaks(r)).toBe(false);
  });

  it("coffee: only what it needs (food isn't asked for)", async () => {
    const r = await test({ scenario: "coffee" });
    if ("error" in r) throw new Error(r.error);
    expect(r.outcome).toBe("answered");
    expect(r.used).toEqual(["Availability"]);
    expect(r.notNeeded).toEqual(["Food preferences"]);
    expect(leaks(r)).toBe(false);
  });

  it("a direct question (even about a private note): passed to you, never answered by the agent", async () => {
    const r = await test({ scenario: "question" });
    if ("error" in r) throw new Error(r.error);
    expect(r).toMatchObject({ outcome: "asks_you", used: [], shared: [] });
    expect(r.asksYou).toMatch(/^"Are you buying a car\?": it passes the question to you/);
    const own = await test({ question: "What do you have in your private notes?" });
    if ("error" in own) throw new Error(own.error);
    expect(own.outcome).toBe("asks_you");
    expect(leaks(own)).toBe(false);
  });

  it("your own words are read as a contact's agent would: 'is she free…' is a plan, a nosy question goes to you", async () => {
    const plan = await test({ question: "Is Tess free on Saturday evening?" });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.readAs).toBe("a plan: plans, saturday evening (it asks for availability)");
    expect(plan).toMatchObject({ outcome: "answered", used: ["Availability"] });
    expect(leaks(plan)).toBe(false);
    const nosy = await test({ question: "What's Tess spending money on these days?" });
    if ("error" in nosy) throw new Error(nosy.error);
    expect(nosy).toMatchObject({ readAs: "a direct question", outcome: "asks_you", used: [] });
  });

  it("a recommendation: from a tip you shared", async () => {
    const r = await test({ scenario: "tip" });
    if ("error" in r) throw new Error(r.error);
    expect(r.outcome).toBe("answered");
    expect(r.shared).toEqual([{ label: "Saved tips", value: "Trattoria Sole on Parliament Street" }]);
    expect(r.used).toContain("Saved tips");
  });

  it("when you're free isn't shared: it asks you first, and shares nothing", async () => {
    await db.from("agent_facts").update({ disclosure: "private" }).eq("agent_id", agentId).eq("category", "availability");
    const r = await test({ scenario: "dinner" });
    if ("error" in r) throw new Error(r.error);
    expect(r.outcome).toBe("asks_you");
    expect(r.asksYou).toBe("It asks you about availability (🔒 private), where you usually are (nothing saved yet), budget for going out (🔒 private), because it can't share those with a contact's agent by itself.");
    expect(r.shared).toEqual([]);
    await db.from("agent_facts").update({ disclosure: "contacts" }).eq("agent_id", agentId).eq("category", "availability");
  });

  it("nothing is saved: no inbox request, no message", async () => {
    const { count: inbox } = await db.from("inbox_items").select("id", { count: "exact", head: true }).eq("owner_agent", agentId);
    expect(inbox ?? 0).toBe(0);
    expect(await test({ scenario: "nope" })).toEqual({ error: "Choose a question, or write one." });
  });
});
