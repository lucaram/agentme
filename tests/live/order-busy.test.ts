/**
 * Busy mode, most orders per 15 minutes, and "out for delivery, arriving in about…". Busy: new orders
 * take longer for an hour (the customer sees it before paying). Capacity: a full window isn't offered
 * ("as soon as possible" moves on; a chosen time gets the earliest with room). A local server stands in
 * for Stripe. Isolated users and business, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/a2a/client", () => ({ sendAgentMessage: vi.fn(async () => ({ ok: true, text: "We open at noon.", data: null, state: "completed", taskId: crypto.randomUUID() })) }));

const middayZone = () => {
  for (let offset = -12; offset <= 14; offset++) {
    const zone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(new Date())) === 12) return zone;
  }
  throw new Error("no midday zone");
};
const roundUp5 = (ms: number) => Math.ceil(ms / 300_000) * 300_000;
const slot = (ms: number) => Math.floor(ms / 900_000) * 900_000;

describe.skipIf(!dbUp)("busy, capacity and arrival times (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let zone: string;
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  beforeAll(async () => {
    f = await planBusinessFixture();
    zone = middayZone();
    const biz = f.business.agent.id;
    await f.db.from("business_prices").insert({ agent_id: biz, group_id: crypto.randomUUID(), kind: "product", category: "Desserts", item: "Tiramisu", variant: null, description: null, tags: [], price_type: "fixed", price: 6, currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null, orderable: true });
    const allWeek = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["10:00", "23:00"]]]));
    await f.db.from("business_ordering").upsert({ agent_id: biz, enabled: true, timezone: zone, notice_minutes: 20, hours: allWeek, pickup_same_as_opening: false, delivery: true, delivery_areas: ["SW1A"] });
    await f.db.from("business_stripe").upsert({ agent_id: biz, stripe_account_id: ACCOUNT, charges_enabled: true, details_submitted: true });
    await f.db.from("agent_identifiers").insert({ agent_id: f.luca.agent.id, kind: "phone", hash: crypto.randomUUID(), hint: "+44 •••• 0123" });
  });
  afterAll(async () => {
    if (!f) return;
    await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id);
    await f.db.from("business_prices").delete().eq("agent_id", f.business.agent.id);
    await f.db.from("notices").delete().eq("user_id", f.business.userId);
    await f.cleanup();
  });

  /** Luca says this in a topic of its own (or the one given); the agent's last reply there. */
  const say = async (text: string, topic?: string) => {
    const { handleOwnerMessage } = await import("@/lib/coordination/orchestrator");
    const { withThread } = await import("@/lib/agents/thread-context");
    const { resolveThread } = await import("@/lib/agents/threads");
    const thread = topic ?? (await resolveThread({ userId: f.luca.agent.owner_id, conversationId: f.myAgent, text }));
    await withThread({ conversationId: f.myAgent, threadId: thread }, () => handleOwnerMessage({ userId: f.luca.agent.owner_id, agent: f.luca.agent, conversationId: f.myAgent, text }));
    const { data } = await f.db.from("messages").select("content, metadata").eq("thread_id", thread).not("sender_agent_id", "is", null).order("created_at", { ascending: false }).limit(1).single();
    return { thread, content: data!.content as string, meta: data!.metadata as Record<string, unknown> };
  };
  /** An open order holding a window at this time. */
  const holding = async (at: number, status = "accepted", type = "pickup") => {
    const { data: mandate } = await f.db.from("mandates").insert({ user_id: f.marco.agent.owner_id, contents: {}, hash: crypto.randomUUID(), nonce: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString(), merchant_agent_id: f.business.agent.id }).select("id").single();
    const { data, error } = await f.db.from("orders").insert({ business_agent_id: f.business.agent.id, buyer_user_id: f.marco.agent.owner_id, buyer_agent_id: f.marco.agent.id, mandate_id: mandate!.id, status, currency: "GBP", total_amount: 600, lines: [], fulfilment: { type, at: new Date(at).toISOString(), ...(type === "delivery" ? { until: new Date(at + 900_000).toISOString(), district: "SW1A" } : {}) }, shared: { name: "Marco" }, stripe_account_id: ACCOUNT, payment_intent_id: `pi_${crypto.randomUUID().slice(0, 8)}` }).select("id").single();
    if (error) throw error;
    return data!.id as string;
  };
  const tiramisu = `I'd like a tiramisu for pickup from @`;

  it("busy +30: 'as soon as possible' is 30 minutes later, and Luca is told why; back to normal undoes it", async () => {
    const { busyOrdersAction } = await import("@/app/(app)/orders/actions");
    auth.agentId = f.luca.agent.id;
    expect(await busyOrdersAction("30")).toEqual({ error: "Not found." });
    auth.agentId = f.business.agent.id;
    const on = await busyOrdersAction("30");
    expect(on.busy?.extra).toBe(30);
    expect(Math.abs(Date.parse(on.busy!.until) - (Date.now() + 3_600_000))).toBeLessThan(10_000);
    const before = Date.now();
    const m = await say(`${tiramisu}${f.business.agent.handle}`);
    expect(m.meta).toMatchObject({ kind: "order_draft", asap: true });
    expect(Date.parse(String(m.meta.at))).toBeGreaterThanOrEqual(before + 50 * 60_000);
    expect(m.content).toContain(`\n(@${f.business.agent.handle} is busy right now, so it's a little longer than usual.)`);
    expect(await busyOrdersAction("off")).toEqual({ busy: null });
    const normal = await say(`${tiramisu}${f.business.agent.handle}`);
    expect(Date.parse(String(normal.meta.at))).toBeLessThanOrEqual(Date.now() + 25 * 60_000);
    expect(normal.content).not.toContain("busy right now");
  });

  it("1 order per 15 minutes: 'as soon as possible' moves to the next window with room", async () => {
    await f.db.from("business_ordering").update({ slot_capacity: 1 }).eq("agent_id", f.business.agent.id);
    const asap = roundUp5(Date.now() + 20 * 60_000);
    const ids = [await holding(asap), await holding(slot(asap) + 900_000, "paid")];
    const m = await say(`${tiramisu}${f.business.agent.handle}`);
    expect(m.meta).toMatchObject({ kind: "order_draft", asap: true, at: new Date(slot(asap) + 1_800_000).toISOString() });
    expect(m.content).toContain("is busy right now");
    // A closed order doesn't hold a window.
    await f.db.from("orders").update({ status: "cancelled" }).in("id", ids);
    const free = await say(`${tiramisu}${f.business.agent.handle}`);
    expect(Date.parse(String(free.meta.at))).toBeLessThan(slot(asap) + 900_000);
  });

  it("a chosen time that's full: the earliest with room, and a yes makes the order", async () => {
    const half = Date.parse(String((await say(`${tiramisu}${f.business.agent.handle} at 13:30`)).meta.at));
    await holding(half);
    const m = await say(`${tiramisu}${f.business.agent.handle} at 13:30`);
    expect(m.meta).toMatchObject({ kind: "order_ask", suggest_at: new Date(half + 900_000).toISOString() });
    expect(m.content).toMatch(new RegExp(`^@\\S+ is fully booked at \\w{3} \\d+ \\w{3}, 13:30\\. The earliest with room is \\w{3} \\d+ \\w{3}, 13:45: shall I make it then\\? Or tell me another time\\.$`));
    const yes = await say("yes", m.thread);
    expect(yes.meta).toMatchObject({ kind: "order_draft", at: new Date(half + 900_000).toISOString() });
    await f.db.from("business_ordering").update({ slot_capacity: null }).eq("agent_id", f.business.agent.id);
  });

  it("out for delivery: 'arriving in about 20 minutes (around …)'; only real choices, only for deliveries", async () => {
    const { markReady, acceptOrder } = await import("@/lib/orders/lifecycle");
    const id = await holding(Date.now() + 3_600_000, "paid", "delivery");
    const pickup = await holding(Date.now() + 3_600_000, "accepted", "pickup");
    expect(await markReady(pickup, f.business.agent.id, 20)).toEqual({ error: "Choose when it'll arrive." });
    expect(await acceptOrder(id, f.business.agent.id)).toEqual({});
    expect(await markReady(id, f.business.agent.id, 7)).toEqual({ error: "Choose when it'll arrive." });
    const sentAt = Date.now();
    expect(await markReady(id, f.business.agent.id, 20)).toEqual({});
    const order = (await f.db.from("orders").select("status, fulfilment").eq("id", id).single()).data!;
    const fulfilment = order.fulfilment as { eta: string; eta_minutes: number };
    expect(order.status).toBe("ready");
    expect(fulfilment.eta_minutes).toBe(20);
    expect(Math.abs(Date.parse(fulfilment.eta) - (sentAt + 20 * 60_000))).toBeLessThan(5_000);
    const around = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(fulfilment.eta));
    const { data: told } = await f.db.from("messages").select("content").eq("sender_agent_id", f.marco.agent.id).eq("metadata->>order_id", id).eq("metadata->>event", "ready").single();
    expect(told!.content).toBe(`🛵 Your order from @${f.business.agent.handle} is on its way: arriving in about 20 minutes (around ${around}).`);
    // The card: on its way, arriving around then.
    auth.agentId = f.marco.agent.id;
    expect(await (await import("@/app/(app)/chats/order-actions")).orderCardAction(id)).toMatchObject({ status: "ready", eta_label: around });
  });
});
