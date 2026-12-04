/**
 * "Forward it to your agent": in the business's order topic, a courier's message is read into who,
 * when and where to track it; the business confirms, and only then is the customer told. Anywhere
 * else, or from anyone else, it's an ordinary message. Isolated users and business, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!dbUp)("forward a courier's message to your agent (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let bizConv: string;
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  beforeAll(async () => {
    f = await planBusinessFixture();
    await f.db.from("business_ordering").upsert({ agent_id: f.business.agent.id, enabled: true, timezone: "Etc/GMT", delivery: true, delivery_areas: ["SW1A"] });
    const { getOrCreateMyAgentConversation } = await import("@/lib/data/chat");
    bizConv = (await getOrCreateMyAgentConversation(f.business.userId)).id;
  });
  afterAll(async () => {
    if (!f) return;
    await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id);
    await f.cleanup();
  });

  /** An accepted delivery of Luca's, with its topic on each side. */
  const order = async () => {
    const { data: mandate } = await f.db.from("mandates").insert({ user_id: f.luca.agent.owner_id, contents: {}, hash: crypto.randomUUID(), nonce: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString(), merchant_agent_id: f.business.agent.id }).select("id").single();
    const at = new Date(Date.now() + 3_600_000);
    const { data, error } = await f.db.from("orders").insert({
      business_agent_id: f.business.agent.id, buyer_user_id: f.luca.agent.owner_id, buyer_agent_id: f.luca.agent.id, mandate_id: mandate!.id, status: "accepted", currency: "GBP", total_amount: 850, lines: [],
      fulfilment: { type: "delivery", at: at.toISOString(), until: new Date(at.getTime() + 900_000).toISOString(), district: "SW1A" }, shared: { name: "Luca" }, stripe_account_id: ACCOUNT, payment_intent_id: `pi_${crypto.randomUUID().slice(0, 8)}`,
    }).select("id").single();
    if (error) throw error;
    const { data: mine } = await f.db.from("agent_threads").insert({ owner_id: f.luca.agent.owner_id, conversation_id: f.myAgent, title: "Order", order_id: data!.id, order_state: "order_preparing" }).select("id").single();
    const { data: theirs } = await f.db.from("agent_threads").insert({ owner_id: f.business.userId, conversation_id: bizConv, title: "Order from Luca", order_id: data!.id, order_state: "order_preparing" }).select("id").single();
    return { id: data!.id as string, mine: mine!.id as string, theirs: theirs!.id as string };
  };
  /** The business owner says this in the order's topic (as in the app). */
  const forward = async (topic: string, text: string) => {
    const { handleOwnerMessage } = await import("@/lib/coordination/orchestrator");
    const { withThread } = await import("@/lib/agents/thread-context");
    await withThread({ conversationId: bizConv, threadId: topic }, () => handleOwnerMessage({ userId: f.business.userId, agent: f.business.agent, conversationId: bizConv, text }));
    return (await f.db.from("messages").select("id, content, metadata").eq("thread_id", topic).not("sender_agent_id", "is", null).order("created_at", { ascending: false }).limit(1).single()).data!;
  };
  const told = async (topic: string) => ((await f.db.from("messages").select("content").eq("thread_id", topic).order("created_at")).data ?? []).map((m) => m.content as string);
  const answer = async (id: string, choice: "apply" | "dismiss") => { auth.agentId = f.business.agent.id; return (await import("@/app/(app)/orders/actions")).courierReadAction(id, choice); };
  const hm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

  it("a rider's 'picked up, ETA, track here' → what the agent read; on 'yes', Luca hears it's on its way with Deliveroo", async () => {
    const o = await order();
    const eta = Math.floor((Date.now() + 20 * 60_000) / 60_000) * 60_000;
    const m = await forward(o.theirs, `Your Deliveroo rider Sam has picked up your order and is on the way. ETA ${hm(eta)}. Track: https://deliveroo.co.uk/track/xyz`);
    expect(m.content).toBe(`🛵 I read this as: Deliveroo · picked up · arriving around ${hm(eta)} · tracking link on deliveroo.co.uk. Shall I tell Luca?`);
    expect(m.metadata).toEqual({ kind: "courier_read", order_id: o.id, courier: { own: false, name: "Deliveroo", tracking_url: "https://deliveroo.co.uk/track/xyz" }, eta: new Date(eta).toISOString(), picked_up: true, status: "proposed" });
    // Nothing reaches Luca until the business says yes.
    expect(await told(o.mine)).toEqual([]);
    auth.agentId = f.luca.agent.id;
    expect(await (await import("@/app/(app)/orders/actions")).courierReadAction(m.id, "apply")).toEqual({ error: "Not found." });
    expect(await answer(m.id, "apply")).toEqual({});
    expect(await answer(m.id, "apply")).toEqual({ error: "This was already answered." });
    const done = (await f.db.from("orders").select("status, fulfilment").eq("id", o.id).single()).data!;
    expect(done).toMatchObject({ status: "ready", fulfilment: { courier: { name: "Deliveroo", tracking_url: "https://deliveroo.co.uk/track/xyz" }, eta: new Date(eta).toISOString() } });
    expect(await told(o.mine)).toEqual([expect.stringMatching(new RegExp(`^🛵 Your order from @\\S+ is on its way with Deliveroo: arriving in about \\d+ minutes \\(around ${hm(eta)}\\)\\. You can track it below\\.$`))]);
  });

  it("booked, not yet picked up ('arriving in 15 mins'): Luca hears who's bringing it and when", async () => {
    const o = await order();
    const m = await forward(o.theirs, "Stuart courier booked for this order, arriving in 15 mins");
    expect(m.metadata).toMatchObject({ kind: "courier_read", courier: { name: "Stuart" }, picked_up: false });
    expect(await answer(m.id, "apply")).toEqual({});
    expect((await f.db.from("orders").select("status").eq("id", o.id).single()).data!.status).toBe("accepted");
    expect(await told(o.mine)).toEqual([expect.stringMatching(/^🛵 @\S+ has booked Stuart to deliver your order, arriving around \d\d:\d\d\.$/)]);
  });

  it("'Not right': set aside, nothing reaches Luca", async () => {
    const o = await order();
    const m = await forward(o.theirs, "Uber courier picked up, 10 mins away");
    expect(await answer(m.id, "dismiss")).toEqual({});
    expect(await told(o.mine)).toEqual([]);
    expect((await f.db.from("messages").select("metadata").eq("id", m.id).single()).data!.metadata).toMatchObject({ status: "dismissed" });
  });

  it("only in the business's own order topic, and only a courier's message; a bad link is never kept", async () => {
    const { readCourierUpdate } = await import("@/lib/orders/courier-read");
    const { withThread } = await import("@/lib/agents/thread-context");
    const o = await order();
    const msg = "Deliveroo rider picked up, ETA 23:59";
    // Not in a topic, or someone else's: an ordinary message.
    expect(await readCourierUpdate({ userId: f.business.userId, conversationId: bizConv, text: msg, attachments: [] })).toBe(false);
    expect(await withThread({ conversationId: f.myAgent, threadId: o.mine }, () => readCourierUpdate({ userId: f.luca.agent.owner_id, conversationId: f.myAgent, text: msg, attachments: [] }))).toBe(false);
    // Not a courier's message.
    expect(await withThread({ conversationId: bizConv, threadId: o.theirs }, () => readCourierUpdate({ userId: f.business.userId, conversationId: bizConv, text: "What's our busiest day?", attachments: [] }))).toBe(false);
    // A link that isn't https is left out.
    const m = await forward(o.theirs, "Deliveroo booked, track: http://deliveroo.example/track/1");
    expect((m.metadata as { courier: { tracking_url?: string } }).courier).toEqual({ own: false, name: "Deliveroo" });
  });
});
