/**
 * The Orders part of the Customer dashboard, from the database: this business's orders only, the period
 * and the one before, what's open now; nothing for a business that has never had an order.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

describe.skipIf(!dbUp)("the Orders dashboard (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const day = 86_400_000;
  beforeAll(async () => {
    f = await planBusinessFixture();
    const biz = f.business.agent.id;
    const mandate = async () => { const r = await f.db.from("mandates").insert({ user_id: f.luca.agent.owner_id, contents: {}, hash: crypto.randomUUID(), nonce: crypto.randomUUID(), expires_at: iso(-60_000), merchant_agent_id: biz }).select("id").single(); if (r.error) throw r.error; return r.data.id; };
    const base = { business_agent_id: biz, buyer_user_id: f.luca.agent.owner_id, currency: "GBP", stripe_account_id: "acct_teststats", fulfilment: { type: "pickup" }, lines: [{ title: "Margherita", quantity: 2, variant_id: "gid://agentme/ProductVariant/a" }] };
    const { error } = await f.db.from("orders").insert([
      { ...base, mandate_id: await mandate(), status: "collected", total_amount: 1700, created_at: iso(2 * day), paid_at: iso(2 * day), accepted_at: iso(2 * day - 5 * 60_000), payment_intent_id: "pi_1" },
      { ...base, mandate_id: await mandate(), status: "declined", total_amount: 900, created_at: iso(day), paid_at: iso(day), refunded_at: iso(day - 60_000), refunded_amount: 900, payment_intent_id: "pi_2" },
      { ...base, mandate_id: await mandate(), status: "paid", total_amount: 850, created_at: iso(60_000), paid_at: iso(60_000), payment_intent_id: "pi_3" },
      // The period before (30 days ago or more).
      { ...base, mandate_id: await mandate(), status: "collected", total_amount: 500, created_at: iso(40 * day), paid_at: iso(40 * day), payment_intent_id: "pi_4" },
    ]);
    if (error) throw error;
  });
  afterAll(async () => { if (f) { await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id); await f.cleanup(); } });

  it("this period's orders, the one before, and what's open now", async () => {
    const { businessOrderStats } = await import("@/lib/orders/stats-server");
    const end = new Date(Math.ceil(now / day) * day).toISOString();
    const start = new Date(Date.parse(end) - 30 * day).toISOString();
    const s = (await businessOrderStats(f.business.agent.id, { start, end, days: 30 }))!;
    expect(s).toMatchObject({ received: 3, previous: 1, gross: 3450, refunds: 900, takings: 2550, collected: 1, open: { toAccept: 1, preparing: 0, ready: 0 }, refunded: { count: 1, declined: 1 }, acceptRate: 50, medianAcceptMinutes: 5 });
    expect(s.best).toEqual([{ title: "Margherita", quantity: 4 }]);
    // Another business, with no orders ever: no Orders section.
    expect(await businessOrderStats(f.luca.agent.id, { start, end, days: 30 })).toBeNull();
  });
});
