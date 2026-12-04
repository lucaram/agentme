/**
 * Delivery times, when the business needs more time: up to 15 minutes later is accepted and the customer
 * told; more is a new time the customer is asked to OK (it sits under "Needs you"). OK → accepted for it;
 * cancel, or no answer in 15 minutes → cancelled and refunded in full. A local server stands in for Stripe.
 * Isolated users and business, deleted afterwards.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ANON_KEY, dbUp, SUPABASE_URL } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";
import type { Database } from "@/lib/database.types";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const middayZone = () => {
  for (let offset = -12; offset <= 14; offset++) {
    const zone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(new Date())) === 12) return zone;
  }
  throw new Error("no midday zone");
};

describe.skipIf(!dbUp)("delivery times: more time from the business (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let server: Server;
  const refunds: string[] = [];
  const env = { base: process.env.STRIPE_API_BASE, key: process.env.STRIPE_SECRET_KEY };
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  let owner: ReturnType<typeof createClient<Database>>;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST" && req.url === "/v1/refunds") { const id = `re_${crypto.randomUUID().slice(0, 8)}`; refunds.push(id); return res.end(JSON.stringify({ id, object: "refund", status: "succeeded", amount: 850 })); }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: "No route" } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    Object.assign(process.env, { STRIPE_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, STRIPE_SECRET_KEY: "sk_test_fake_agentme" });
    f = await planBusinessFixture();
    const allWeek = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["10:00", "23:00"]]]));
    await f.db.from("business_ordering").upsert({ agent_id: f.business.agent.id, enabled: true, timezone: middayZone(), hours: allWeek, pickup_same_as_opening: false, delivery: true, delivery_areas: ["SW1A"] });
    await f.db.from("business_stripe").upsert({ agent_id: f.business.agent.id, stripe_account_id: ACCOUNT, charges_enabled: true, details_submitted: true });
    owner = createClient<Database>(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
    const signedIn = await owner.auth.signInWithPassword({ email: f.luca.email, password: f.password });
    if (signedIn.error) throw signedIn.error;
  });
  afterAll(async () => {
    for (const [name, value] of [["STRIPE_API_BASE", env.base], ["STRIPE_SECRET_KEY", env.key]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await new Promise((resolve) => server.close(resolve));
    if (f) {
      await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id);
      await f.db.from("notices").delete().eq("user_id", f.business.userId);
      await f.cleanup();
    }
  });

  /** A paid delivery, "as soon as possible" (12:40–12:55 or so), in its own topic in Luca's My Agent; the business has its topic too. */
  const paidOrder = async () => {
    const { data: mandate, error: mError } = await f.db.from("mandates").insert({ user_id: f.luca.agent.owner_id, contents: {}, hash: crypto.randomUUID(), nonce: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString(), merchant_agent_id: f.business.agent.id }).select("id").single();
    if (mError) throw mError;
    const at = new Date(Math.ceil((Date.now() + 45 * 60_000) / 300_000) * 300_000);
    const { data: order, error } = await f.db.from("orders").insert({
      business_agent_id: f.business.agent.id, buyer_user_id: f.luca.agent.owner_id, buyer_agent_id: f.luca.agent.id, mandate_id: mandate!.id, status: "paid",
      currency: "GBP", total_amount: 850, lines: [{ product_id: "p", variant_id: "v", title: "Margherita", quantity: 1, unit_amount: 850 }],
      fulfilment: { type: "delivery", at: at.toISOString(), until: new Date(at.getTime() + 15 * 60_000).toISOString(), asap: true, district: "SW1A" },
      shared: { name: "Luca" }, stripe_account_id: ACCOUNT, payment_intent_id: `pi_${crypto.randomUUID().slice(0, 8)}`,
      paid_at: new Date().toISOString(), accept_by: new Date(Date.now() + 15 * 60_000).toISOString(),
    }).select("*").single();
    if (error) throw error;
    const { data: topic } = await f.db.from("agent_threads").insert({ owner_id: f.luca.agent.owner_id, conversation_id: f.myAgent, title: "Margherita", order_id: order!.id, order_state: "order_waiting" }).select("id").single();
    const { announce } = await import("@/lib/orders/notify");
    await announce(order as never, "paid");
    return { id: order!.id as string, at, topic: topic!.id as string };
  };
  const row = async (id: string) => (await f.db.from("orders").select("status, fulfilment, accept_by, accepted_at, reason, refunded_at").eq("id", id).single()).data!;
  const told = async (topic: string) => (await f.db.from("messages").select("content, metadata").eq("thread_id", topic).order("created_at", { ascending: false }).limit(1).single()).data!;
  const bizNote = async (orderId: string) => {
    const { data: t } = await f.db.from("agent_threads").select("id, order_state").eq("order_id", orderId).eq("owner_id", f.business.userId).single();
    const { data: m } = await f.db.from("messages").select("content").eq("thread_id", t!.id).order("created_at", { ascending: false }).limit(1).single();
    return { state: t!.order_state, last: m!.content };
  };
  const lifecycle = () => import("@/lib/orders/lifecycle");
  const HHMM = "\\d\\d:\\d\\d";

  it("only the choices offered (15, 30, 45 or 60 minutes)", async () => {
    const o = await paidOrder();
    expect(await (await lifecycle()).acceptOrder(o.id, f.business.agent.id, 7)).toEqual({ error: "Choose how much later." });
    expect((await row(o.id)).status).toBe("paid");
  });

  it("30 minutes later: Luca is asked (under Needs you), sees the new time on the card, and OKs it → accepted for it", async () => {
    const o = await paidOrder();
    const { acceptOrder, confirmNewTime } = await lifecycle();
    expect(await acceptOrder(o.id, f.business.agent.id, 30)).toEqual({});
    const asked = await row(o.id);
    expect(asked).toMatchObject({ status: "time_proposed", accepted_at: null, fulfilment: { at: o.at.toISOString(), proposed: { at: new Date(o.at.getTime() + 30 * 60_000).toISOString(), until: new Date(o.at.getTime() + 45 * 60_000).toISOString(), later: 30 } } });
    // 15 minutes to answer.
    expect(Math.abs(Date.parse(asked.accept_by!) - (Date.now() + 15 * 60_000))).toBeLessThan(10_000);
    const m = await told(o.topic);
    expect(m.metadata).toMatchObject({ kind: "order_update", event: "time_proposed" });
    expect(m.content).toMatch(new RegExp(`^⏰ @\\S+ can't make ${HHMM}–${HHMM}: they can deliver it ${HHMM}–${HHMM} instead \\(30 minutes later\\)\\. Is that OK\\? Confirm by ${HHMM}, or your order is cancelled and you're refunded £8\\.50 in full\\.$`));
    // Luca's topic needs him; the business waits.
    const needs = await owner.rpc("my_agent_topic_page", { p_conversation: f.myAgent, p_group: "needs", p_as_of: new Date().toISOString() });
    expect((needs.data as { items: { id: string; task_status: string }[] }).items).toContainEqual(expect.objectContaining({ id: o.topic, task_status: "order_new_time" }));
    expect((await bizNote(o.id)).state).toBe("order_new_time_sent");
    // The card: the new time, for Luca to OK.
    auth.agentId = f.luca.agent.id;
    const card = await (await import("@/app/(app)/chats/order-actions")).orderCardAction(o.id);
    expect(card).toMatchObject({ side: "customer", status: "time_proposed", proposed: { later: 30, label: expect.stringMatching(new RegExp(`^${HHMM}–${HHMM}$`)) } });

    // Only Luca can OK it.
    expect(await confirmNewTime(o.id, f.marco.agent.owner_id)).toEqual({ error: "Not found." });
    expect(await confirmNewTime(o.id, f.luca.agent.owner_id)).toEqual({});
    const done = await row(o.id);
    expect(done.status).toBe("accepted");
    expect(done.accepted_at).toBeTruthy();
    expect(done.fulfilment).toEqual({ type: "delivery", at: new Date(o.at.getTime() + 30 * 60_000).toISOString(), until: new Date(o.at.getTime() + 45 * 60_000).toISOString(), asap: true, later: 30, district: "SW1A" });
    expect((await told(o.topic)).content).toMatch(new RegExp(`^👍 Great: @\\S+ is preparing your order, arriving ${HHMM}–${HHMM}\\. I'll tell you when it's on its way\\.$`));
    expect(await bizNote(o.id)).toEqual({ state: "order_preparing", last: expect.stringMatching(new RegExp(`^👍 Luca is OK with the new time \\(${HHMM}–${HHMM}\\): prepare the order\\.$`)) });
    expect(await confirmNewTime(o.id, f.luca.agent.owner_id)).toEqual({ error: "There's no new time to confirm." });
  });

  it("the new time doesn't suit Luca: cancelled and refunded in full, and the business is told", async () => {
    const o = await paidOrder();
    const { acceptOrder, cancelOrder, NEW_TIME_DECLINED } = await lifecycle();
    expect(await acceptOrder(o.id, f.business.agent.id, 45)).toEqual({});
    const before = refunds.length;
    expect(await cancelOrder(o.id, f.luca.agent.owner_id)).toEqual({});
    expect(await row(o.id)).toMatchObject({ status: "cancelled", reason: NEW_TIME_DECLINED, refunded_at: expect.any(String) });
    expect(refunds.length).toBe(before + 1);
    expect((await told(o.topic)).content).toBe(`↩️ OK, I've cancelled your order with @${f.business.agent.handle}. You've been refunded £8.50 in full.`);
    expect(await bizNote(o.id)).toEqual({ state: "order_cancelled", last: "↩️ Luca couldn't make the new time, so the order was cancelled and they were refunded (£8.50)." });
  });

  it("no answer in 15 minutes: cancelled and refunded (Luca never agreed to it)", async () => {
    const o = await paidOrder();
    const { acceptOrder, confirmNewTime, expireUnconfirmedTimes, NEW_TIME_UNANSWERED } = await lifecycle();
    expect(await acceptOrder(o.id, f.business.agent.id, 60)).toEqual({});
    await f.db.from("orders").update({ accept_by: new Date(Date.now() - 1000).toISOString() }).eq("id", o.id);
    expect(await confirmNewTime(o.id, f.luca.agent.owner_id)).toEqual({ error: "It's too late to confirm: the order is being refunded." });
    expect(await expireUnconfirmedTimes()).toBeGreaterThanOrEqual(1);
    expect(await row(o.id)).toMatchObject({ status: "cancelled", reason: NEW_TIME_UNANSWERED, refunded_at: expect.any(String) });
    expect((await told(o.topic)).content).toBe(`↩️ You didn't confirm @${f.business.agent.handle}'s new time, so your order was cancelled and you've been refunded £8.50 in full.`);
    expect((await bizNote(o.id)).last).toBe("↩️ Luca didn't confirm the new time within 15 minutes, so the order was cancelled and they were refunded (£8.50).");
  });

  it("15 minutes later is just accepted, and the window moves with it", async () => {
    const o = await paidOrder();
    expect(await (await lifecycle()).acceptOrder(o.id, f.business.agent.id, 15)).toEqual({});
    expect(await row(o.id)).toMatchObject({ status: "accepted", fulfilment: { at: new Date(o.at.getTime() + 15 * 60_000).toISOString(), until: new Date(o.at.getTime() + 30 * 60_000).toISOString(), later: 15 } });
  });
});
