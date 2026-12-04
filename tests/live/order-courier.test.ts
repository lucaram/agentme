/**
 * Who's delivering: the business books any courier as it always does (Uber Direct, Deliveroo, a local
 * courier…) and says who, with a tracking link; the customer is told and can follow it. Own staff with
 * nothing to track says nothing new. Isolated users and business, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!dbUp)("courier details (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  beforeAll(async () => {
    f = await planBusinessFixture();
    await f.db.from("business_ordering").upsert({ agent_id: f.business.agent.id, enabled: true, timezone: "Etc/GMT", delivery: true, delivery_areas: ["SW1A"] });
  });
  afterAll(async () => {
    if (!f) return;
    await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id);
    await f.cleanup();
  });

  const order = async (type: "pickup" | "delivery", status = "accepted") => {
    const { data: mandate } = await f.db.from("mandates").insert({ user_id: f.luca.agent.owner_id, contents: {}, hash: crypto.randomUUID(), nonce: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString(), merchant_agent_id: f.business.agent.id }).select("id").single();
    const at = new Date(Date.now() + 3_600_000);
    const { data, error } = await f.db.from("orders").insert({
      business_agent_id: f.business.agent.id, buyer_user_id: f.luca.agent.owner_id, buyer_agent_id: f.luca.agent.id, mandate_id: mandate!.id, status, currency: "GBP", total_amount: 850, lines: [],
      fulfilment: { type, at: at.toISOString(), ...(type === "delivery" ? { until: new Date(at.getTime() + 900_000).toISOString(), district: "SW1A" } : {}) },
      shared: { name: "Luca" }, stripe_account_id: ACCOUNT, payment_intent_id: `pi_${crypto.randomUUID().slice(0, 8)}`,
    }).select("id").single();
    if (error) throw error;
    const { data: topic } = await f.db.from("agent_threads").insert({ owner_id: f.luca.agent.owner_id, conversation_id: f.myAgent, title: "Order", order_id: data!.id, order_state: "order_preparing" }).select("id").single();
    return { id: data!.id as string, topic: topic!.id as string };
  };
  const told = async (topic: string) => (await f.db.from("messages").select("content, metadata").eq("thread_id", topic).order("created_at")).data ?? [];
  const act = async (...args: Parameters<Awaited<typeof import("@/app/(app)/orders/actions")>["businessOrderAction"]>) => {
    auth.agentId = f.business.agent.id;
    return (await import("@/app/(app)/orders/actions")).businessOrderAction(...args);
  };
  const card = async (id: string) => { auth.agentId = f.luca.agent.id; return (await import("@/app/(app)/chats/order-actions")).orderCardAction(id); };

  it("a courier booked (any service, with a tracking link): Luca is told, sees who and where to track it", async () => {
    const o = await order("delivery");
    expect(await act(o.id, "courier", "", 0, { name: "Deliveroo", tracking_url: "javascript:alert(1)" })).toEqual({ error: "The tracking link must be a full https:// address." });
    expect(await act(o.id, "courier", "", 0, { name: "Deliveroo", tracking_url: "https://deliveroo.co.uk/track/abc123" })).toEqual({});
    expect(await told(o.topic)).toEqual([{ content: `🛵 @${f.business.agent.handle} has booked Deliveroo to deliver your order. You can track it below.`, metadata: { kind: "order_update", order_id: o.id, event: "courier_booked", tracking_url: "https://deliveroo.co.uk/track/abc123" } }]);
    expect(await card(o.id)).toMatchObject({ status: "accepted", courier: { own: false, name: "Deliveroo", tracking_url: "https://deliveroo.co.uk/track/abc123", tracking_site: "deliveroo.co.uk" } });
    // Out for delivery with it (and an arrival time): "on its way with Deliveroo".
    expect(await act(o.id, "ready", "", 20, { name: "Deliveroo", tracking_url: "https://deliveroo.co.uk/track/abc123" })).toEqual({});
    const last = (await told(o.topic)).at(-1)!;
    expect(last.content).toMatch(new RegExp(`^🛵 Your order from @\\S+ is on its way with Deliveroo: arriving in about 20 minutes \\(around \\d\\d:\\d\\d\\)\\. You can track it below\\.$`));
    expect(last.metadata).toMatchObject({ event: "ready", tracking_url: "https://deliveroo.co.uk/track/abc123" });
    expect(await card(o.id)).toMatchObject({ status: "ready", courier: { name: "Deliveroo" } });
  });

  it("own staff with nothing to track: nothing new to say; going out still says when", async () => {
    const o = await order("delivery");
    expect(await act(o.id, "courier", "", 0, { own: true })).toEqual({});
    expect(await told(o.topic)).toEqual([]);
    expect(await act(o.id, "ready", "", 0, { own: true })).toEqual({});
    expect((await told(o.topic)).map((m) => m.content)).toEqual([`🛵 Your order from @${f.business.agent.handle} is on its way.`]);
  });

  it("only a delivery has a courier, and only once it's accepted", async () => {
    const pickup = await order("pickup");
    expect(await act(pickup.id, "courier", "", 0, { name: "Stuart" })).toEqual({ error: "Only a delivery has a courier." });
    const paid = await order("delivery", "paid");
    expect(await act(paid.id, "courier", "", 0, { name: "Stuart" })).toEqual({ error: "Accept the order first." });
  });
});
