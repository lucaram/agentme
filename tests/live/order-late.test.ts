/**
 * Late orders and how long orders really take. The business is reminded when an order isn't out (or
 * ready) in time; the customer is told 10 minutes after it was due; once each. The Orders tab learns
 * the real times from "as soon as possible" orders. Isolated users and business, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!dbUp)("late orders and learned times (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  beforeAll(async () => {
    f = await planBusinessFixture();
    await f.db.from("business_ordering").upsert({ agent_id: f.business.agent.id, enabled: true, timezone: "Etc/GMT", delivery: true, delivery_areas: ["SW1A"] });
  });
  afterAll(async () => {
    if (!f) return;
    await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id);
    await f.db.from("notices").delete().eq("user_id", f.business.userId);
    await f.cleanup();
  });

  /** An order of Luca's, in its own topic (and the business's), due at `at`. */
  const order = async (o: { type: "pickup" | "delivery"; status: string; at: number; asap?: boolean; paid?: number; ready?: number; closed?: number; eta?: number }) => {
    const { data: mandate } = await f.db.from("mandates").insert({ user_id: f.luca.agent.owner_id, contents: {}, hash: crypto.randomUUID(), nonce: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString(), merchant_agent_id: f.business.agent.id }).select("id").single();
    const iso = (ms?: number) => (ms === undefined ? null : new Date(ms).toISOString());
    const { data, error } = await f.db.from("orders").insert({
      business_agent_id: f.business.agent.id, buyer_user_id: f.luca.agent.owner_id, buyer_agent_id: f.luca.agent.id, mandate_id: mandate!.id, status: o.status, currency: "GBP", total_amount: 850, lines: [],
      fulfilment: { type: o.type, at: iso(o.at), ...(o.type === "delivery" ? { until: iso(o.at + 900_000), district: "SW1A" } : {}), ...(o.asap ? { asap: true } : {}), ...(o.eta ? { eta: iso(o.eta), eta_minutes: 20 } : {}) },
      shared: { name: "Luca" }, stripe_account_id: ACCOUNT, payment_intent_id: `pi_${crypto.randomUUID().slice(0, 8)}`,
      paid_at: iso(o.paid ?? o.at - 3_600_000), ready_at: iso(o.ready), closed_at: iso(o.closed),
    }).select("id").single();
    if (error) throw error;
    const { data: mine } = await f.db.from("agent_threads").insert({ owner_id: f.luca.agent.owner_id, conversation_id: f.myAgent, title: "Order", order_id: data!.id, order_state: "order_preparing" }).select("id").single();
    const { getOrCreateMyAgentConversation } = await import("@/lib/data/chat");
    const bizConv = await getOrCreateMyAgentConversation(f.business.userId);
    const { data: theirs } = await f.db.from("agent_threads").insert({ owner_id: f.business.userId, conversation_id: bizConv.id, title: "Order from Luca", order_id: data!.id, order_state: "order_preparing" }).select("id").single();
    return { id: data!.id as string, mine: mine!.id as string, theirs: theirs!.id as string };
  };
  const said = async (thread: string) => ((await f.db.from("messages").select("content").eq("thread_id", thread).order("created_at")).data ?? []).map((m) => m.content as string);
  const hm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

  it("a delivery not out 10 minutes before its window: the business is reminded; once its window has passed, Luca is told too; once each", async () => {
    const { warnLateOrders } = await import("@/lib/orders/lifecycle");
    const due = Math.floor((Date.now() + 5 * 60_000) / 60_000) * 60_000;
    const o = await order({ type: "delivery", status: "accepted", at: due });
    expect(await warnLateOrders(new Date(), f.business.agent.id)).toBeGreaterThanOrEqual(1);
    expect(await said(o.theirs)).toEqual([`⚠️ Luca's order is due ${hm(due)}–${hm(due + 900_000)} and isn't out for delivery yet.`]);
    expect(await said(o.mine)).toEqual([]);
    const notice = (await f.db.from("notices").select("text").eq("user_id", f.business.userId).order("created_at", { ascending: false }).limit(1).single()).data!;
    expect(notice.text).toBe(`⚠️ Luca's order is due ${hm(due)}–${hm(due + 900_000)} and isn't out for delivery yet.`);
    // Nothing new on the next run.
    await warnLateOrders(new Date(), f.business.agent.id);
    expect(await said(o.theirs)).toHaveLength(1);
    // 10 minutes after the window's end: Luca is told, and the business hears that he was.
    await warnLateOrders(new Date(due + 26 * 60_000), f.business.agent.id);
    expect(await said(o.mine)).toEqual([`⏰ Sorry, your order from @${f.business.agent.handle} is running late: it was due ${hm(due)}–${hm(due + 900_000)}. I've let them know. You can also message them in your chat with @${f.business.agent.handle}.`]);
    expect((await said(o.theirs)).at(-1)).toBe(`⏰ Luca has been told their order is running late (it was due ${hm(due)}–${hm(due + 900_000)}).`);
    await warnLateOrders(new Date(due + 40 * 60_000), f.business.agent.id);
    expect(await said(o.mine)).toHaveLength(1);
  });

  it("on its way with an arrival time: late only after that time; a pickup that's ready isn't late", async () => {
    const { warnLateOrders } = await import("@/lib/orders/lifecycle");
    const due = Date.now() - 30 * 60_000;
    const out = await order({ type: "delivery", status: "ready", at: due, eta: Date.now() + 5 * 60_000 });
    const ready = await order({ type: "pickup", status: "ready", at: due });
    await warnLateOrders(new Date(), f.business.agent.id);
    expect([await said(out.mine), await said(ready.mine), await said(ready.theirs)]).toEqual([[], [], []]);
    await warnLateOrders(new Date(Date.now() + 16 * 60_000), f.business.agent.id);
    expect(await said(out.mine)).toEqual([`⏰ Sorry, your order from @${f.business.agent.handle} is taking longer than expected. It's on its way, and I've let them know.`]);
  });

  it("a pickup not ready at its time: the business is reminded; 10 minutes later Luca is told", async () => {
    const { warnLateOrders } = await import("@/lib/orders/lifecycle");
    const due = Math.floor((Date.now() - 12 * 60_000) / 60_000) * 60_000;
    const o = await order({ type: "pickup", status: "accepted", at: due });
    await warnLateOrders(new Date(), f.business.agent.id);
    expect(await said(o.theirs)).toEqual([`⚠️ Luca's order is due ${hm(due)} and isn't ready yet.`, `⏰ Luca has been told their order is running late (it was due ${hm(due)}).`]);
    expect(await said(o.mine)).toEqual([`⏰ Sorry, your order from @${f.business.agent.handle} isn't ready yet: it was due ${hm(due)}. I've let them know.`]);
  });

  it("learns how long orders really take: only from 10+ 'as soon as possible' orders", async () => {
    const { learnedTimes } = await import("@/lib/orders/learned");
    const old = Date.now() - 86_400_000;
    const take = [28, 30, 31, 33, 34, 36, 37, 39, 41];
    for (const m of take) await order({ type: "pickup", status: "collected", at: old, asap: true, paid: old, ready: old + m * 60_000 });
    // A chosen time says nothing about speed.
    await order({ type: "pickup", status: "collected", at: old, paid: old, ready: old + 5 * 60_000 });
    expect((await learnedTimes(f.business.agent.id)).pickup).toBeNull();
    await order({ type: "pickup", status: "collected", at: old, asap: true, paid: old, ready: old + 35 * 60_000 });
    expect(await learnedTimes(f.business.agent.id)).toEqual({ pickup: { minutes: 35, orders: 10 }, delivery: null });
  });
});
