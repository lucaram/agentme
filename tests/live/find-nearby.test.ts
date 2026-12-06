/**
 * Finding businesses near you, against the local database: which businesses are found (by their public
 * prices, name or description; in a town their own address names; nearest first, within 10 km, or 30 km
 * when fewer than two are that close), and what My Agent says. The model is the mock; asking the
 * businesses' agents needs a server, so their cells stay unanswered here. Isolated users, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, dbUp } from "./env";

// Asking the businesses' agents goes over A2A to a running server: here, only who would be asked.
const asked = vi.hoisted(() => ({ compared: [] as string[][], one: [] as string[][] }));
vi.mock("@/lib/compare/run", () => ({ compareBusinesses: async (o: { businesses: { id: string }[] }) => { asked.compared.push(o.businesses.map((b) => b.id)); } }));
vi.mock("@/lib/agents/ask-business", () => ({ askBusinessesFor: async (_a: unknown, _c: unknown, b: { id: string }[]) => { asked.one.push(b.map((x) => x.id)); } }));
const { businessesNear, findNearby } = await import("@/lib/discovery/find");
import { placeNamed } from "@/lib/geo";
import { getOrCreateMyAgentConversation } from "@/lib/data/chat";
import type { AgentRow } from "@/lib/data/agents";

const tag = crypto.randomUUID().slice(0, 6);
/** A word only this run's menus have (letters only, as search words are). */
const word = `margherita${tag.replace(/[0-9]/g, (d) => "qrstuvwxyz"[Number(d)])}`;
const made: string[] = [];
const account = async (handle: string, type: "personal" | "business", info: Record<string, unknown> = {}) => {
  const { data, error } = await admin().auth.admin.createUser({ email: `${handle}@agentme.test`, password: "password123", email_confirm: true });
  if (error) throw error;
  made.push(data.user.id);
  const { data: agent } = await admin().from("agents").insert({ owner_id: data.user.id, handle, display_name: handle, type, contact_policy: "anyone", business_info: info }).select("*").single();
  return agent as AgentRow;
};
const price = (agent: AgentRow, item: string, value: number, extra: Record<string, unknown> = {}) =>
  admin().from("business_prices").insert({ agent_id: agent.id, item, price: value, currency: "GBP", ...extra });

let bella: AgentRow, napoli: AgentRow, sole: AgentRow, glasgow: AgentRow, hidden: AgentRow, me: AgentRow;
beforeAll(async () => {
  if (!dbUp) return;
  bella = await account(`bella_${tag}`, "business", { address: "12 Leith Walk, Edinburgh EH6 5AA" });
  napoli = await account(`napoli_${tag}`, "business", { address: "3 High Street, Musselburgh" });
  sole = await account(`sole_${tag}`, "business", { address: "Rose Street, Edinburgh", about: "A family pizzeria since 1990." });
  glasgow = await account(`gpizza_${tag}`, "business", { address: "Buchanan Street, Glasgow G1 2FF" });
  hidden = await account(`hidden_${tag}`, "business", { address: "Edinburgh" });
  await price(bella, word, 7.5);
  await price(napoli, word, 8.9);
  await price(glasgow, word, 6);
  // A price only its customers see, or hidden: not what finds a business.
  await price(hidden, word, 5, { visibility: "customers" });
  me = await account(`john_${tag}`, "personal");
});
afterAll(async () => {
  for (const id of made) { await admin().from("conversations").delete().eq("created_by", id); await admin().from("agents").delete().eq("owner_id", id); await admin().auth.admin.deleteUser(id); }
});

describe.skipIf(!dbUp)("finding businesses near you", () => {
  it("by what they publicly offer, near where you are, nearest first (Glasgow's is too far from Edinburgh)", async () => {
    const found = await businessesNear([word, "pizzeria"], placeNamed("Edinburgh", "GB")!);
    const ids = found.map((b) => b.id);
    expect(ids).toEqual(expect.arrayContaining([bella.id, napoli.id, sole.id]));
    expect(ids).not.toContain(glasgow.id);
    expect(ids).not.toContain(hidden.id); // its only Margherita price is for customers
    expect(found.find((b) => b.id === napoli.id)!.km).toBeGreaterThan(8);
    expect(found[found.length - 1].id).toBe(napoli.id); // the furthest last
  });

  it("from Glasgow: only Glasgow's, even looking wider (the Edinburgh ones are 70 km away)", async () => {
    const found = await businessesNear([word], placeNamed("Glasgow", "GB")!);
    expect(found.map((b) => b.id)).toEqual([glasgow.id]);
  });

  it("My Agent: asks where when it can't tell; says when there's nothing on AGENTME; otherwise compares", async () => {
    const conv = await getOrCreateMyAgentConversation(me.owner_id);
    const said = async () => (await admin().from("messages").select("content, metadata").eq("conversation_id", conv.id).order("created_at", { ascending: false }).limit(2)).data!;
    // Nowhere to look (no 📍, no usual place): it asks.
    expect(await findNearby({ agent: me, conversationId: conv.id, text: `Cheapest ${word} near me` })).toBe(true);
    expect((await said())[0].content).toMatch(/Where should I look/);
    // Nothing that sells it nearby: it says so and lets the usual look-up carry on.
    expect(await findNearby({ agent: me, conversationId: conv.id, text: "Cheapest unobtainium near me", here: "Edinburgh, United Kingdom" })).toBe(false);
    expect((await said())[0].content).toMatch(/No business on AGENTME near Edinburgh/);
    // Found: the comparison card goes to their agents (only the question).
    expect(await findNearby({ agent: me, conversationId: conv.id, text: `Cheapest ${word} near me`, here: "Edinburgh, United Kingdom" })).toBe(true);
    expect((await said())[0].content).toMatch(/^Found \d near Edinburgh: .*@bella_/);
    expect(asked.compared.at(-1)).toEqual(expect.arrayContaining([bella.id, napoli.id]));
    // From Glasgow, only one sells it: just that business's agent is asked.
    expect(await findNearby({ agent: me, conversationId: conv.id, text: `Cheapest ${word} near me`, here: "Glasgow, United Kingdom" })).toBe(true);
    expect(asked.one.at(-1)).toEqual([glasgow.id]);
  });
});
