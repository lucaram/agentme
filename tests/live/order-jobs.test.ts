/**
 * Courier partners on AGENTME: a business's local courier (a business contact) gets each accepted
 * delivery as a job in its own My Agent: accept (then the customer's address), picked up, delivered;
 * each step updates the customer. Declined or not answered: the business is told at once. Isolated
 * users and businesses, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!dbUp)("courier partners (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  const tag = Math.random().toString(36).slice(2, 7);
  const users: string[] = [];
  let courier: { id: string; owner_id: string; handle: string };
  let stranger: { id: string };
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  const make = async (key: string, name: string) => {
    const { data: u, error } = await f.db.auth.admin.createUser({ email: `${key}${tag}@jobs.test`, password: "jobs-password", email_confirm: true });
    if (error) throw error;
    users.push(u.user.id);
    const { data: a } = await f.db.from("agents").insert({ owner_id: u.user.id, handle: `${key}${tag}`, display_name: name, type: "business", contact_policy: "anyone" }).select("id, owner_id, handle").single();
    return a!;
  };
  beforeAll(async () => {
    f = await planBusinessFixture();
    courier = await make("fastbikes", "Fast Bikes");
    stranger = await make("otherco", "Other Couriers");
    await f.db.from("contacts").insert({ requester_agent: f.business.agent.id, addressee_agent: courier.id, status: "accepted" });
    await f.db.from("agents").update({ business_info: { address: "1 Parliament Street, London SW1A 2AA" } }).eq("id", f.business.agent.id);
    await f.db.from("business_ordering").upsert({ agent_id: f.business.agent.id, enabled: true, timezone: "Etc/GMT", delivery: true, delivery_areas: ["SW1A"], courier_partner_id: courier.id });
  });
  afterAll(async () => {
    if (!f) return;
    await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id);
    await f.db.from("contacts").delete().eq("requester_agent", f.business.agent.id);
    await f.db.from("notices").delete().in("user_id", [f.business.userId, ...users]);
    for (const id of users) { await f.db.from("conversations").delete().eq("created_by", id); await f.db.from("agents").delete().eq("owner_id", id); await f.db.auth.admin.deleteUser(id); }
    await f.cleanup();
  });

  /** A paid delivery of Luca's (its topics opened as in the app), then accepted by the business. */
  const acceptedOrder = async () => {
    const { data: mandate } = await f.db.from("mandates").insert({ user_id: f.luca.agent.owner_id, contents: {}, hash: crypto.randomUUID(), nonce: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString(), merchant_agent_id: f.business.agent.id }).select("id").single();
    const at = new Date(Date.now() + 3_600_000);
    const { data: row, error } = await f.db.from("orders").insert({
      business_agent_id: f.business.agent.id, buyer_user_id: f.luca.agent.owner_id, buyer_agent_id: f.luca.agent.id, mandate_id: mandate!.id, status: "paid", currency: "GBP", total_amount: 1150,
      lines: [{ product_id: "p", variant_id: "v", title: "Garlic Naan", quantity: 2, unit_amount: 450 }, { product_id: "d", variant_id: `gid://agentme/Delivery/${f.business.agent.id}/fee`, title: "Delivery", quantity: 1, unit_amount: 250 }],
      fulfilment: { type: "delivery", at: at.toISOString(), until: new Date(at.getTime() + 900_000).toISOString(), district: "SW1A" },
      shared: { name: "Luca", phone: "+44 7700 900123", address: { line1: "1 Work Street", line2: "", city: "London", postcode: "SW1A 1AA", instructions: "Reception" } },
      stripe_account_id: ACCOUNT, payment_intent_id: `pi_${crypto.randomUUID().slice(0, 8)}`, paid_at: new Date().toISOString(), accept_by: new Date(Date.now() + 900_000).toISOString(),
    }).select("*").single();
    if (error) throw error;
    const { data: mine } = await f.db.from("agent_threads").insert({ owner_id: f.luca.agent.owner_id, conversation_id: f.myAgent, title: "Order", order_id: row!.id, order_state: "order_waiting" }).select("id").single();
    const { announce } = await import("@/lib/orders/notify");
    await announce(row as never, "paid");
    const { acceptOrder } = await import("@/lib/orders/lifecycle");
    expect(await acceptOrder(row!.id, f.business.agent.id)).toEqual({});
    return { id: row!.id as string, mine: mine!.id as string };
  };
  const jobTopic = async (orderId: string) => (await f.db.from("agent_threads").select("id, order_state, title").eq("order_id", orderId).eq("owner_id", courier.owner_id).single()).data!;
  const said = async (thread: string) => ((await f.db.from("messages").select("content").eq("thread_id", thread).order("created_at")).data ?? []).map((m) => m.content as string);
  const bizSaid = async (orderId: string) => said((await f.db.from("agent_threads").select("id").eq("order_id", orderId).eq("owner_id", f.business.userId).single()).data!.id);
  const as = (id: string) => { auth.agentId = id; };
  const actions = () => import("@/app/(app)/orders/actions");

  it("only a business contact can be the courier partner", async () => {
    const { canPartner, businessContacts } = await import("@/lib/ordering/partners");
    expect(await canPartner(f.business.agent.id, courier.id)).toBe(true);
    expect(await canPartner(f.business.agent.id, stranger.id)).toBe(false);
    expect((await businessContacts(f.business.agent.id)).map((b) => b.handle)).toEqual([courier.handle]);
  });

  it("accepted → a job in the courier's My Agent (no customer address yet) → accept → picked up → delivered; Luca hears each step", async () => {
    const o = await acceptedOrder();
    const topic = await jobTopic(o.id);
    expect(topic).toMatchObject({ order_state: "job_offered", title: expect.stringMatching(/^Delivery for Trattoria Sole → SW1A · \d\d:\d\d–\d\d:\d\d$/) });
    expect(await said(topic.id)).toEqual([expect.stringMatching(new RegExp(`^🛵 New delivery job from @${f.business.agent.handle}: pick up at Trattoria Sole \\(1 Parliament Street, London SW1A 2AA\\), deliver to SW1A \\d\\d:\\d\\d–\\d\\d:\\d\\d\\. Accept within 10 minutes\\.$`))]);
    const notice = (await f.db.from("notices").select("text, needs_action, resolved_at").eq("user_id", courier.owner_id).single()).data!;
    expect(notice).toMatchObject({ needs_action: true, resolved_at: null });
    expect((await bizSaid(o.id)).at(-1)).toBe("🛵 I've asked your courier partner Fast Bikes to deliver it. They have 10 minutes to accept.");
    // Before accepting: where from, which area, when: not the customer's address or phone.
    as(courier.id);
    expect(await (await actions()).jobCardAction(o.id)).toMatchObject({ status: "offered", district: "SW1A", items: 2, dropoff: null, business: { name: "Trattoria Sole" } });
    // Only the courier it was offered to.
    as(stranger.id);
    expect(await (await actions()).jobAction(o.id, "accept")).toEqual({ error: "Not found." });
    expect(await (await actions()).jobCardAction(o.id)).toEqual({ error: "Not found." });

    as(courier.id);
    expect(await (await actions()).jobAction(o.id, "accept")).toEqual({});
    expect(await (await actions()).jobAction(o.id, "accept")).toEqual({ error: "You've already accepted this job." });
    expect((await jobTopic(o.id)).order_state).toBe("job_accepted");
    expect((await f.db.from("notices").select("resolved_at").eq("user_id", courier.owner_id).single()).data!.resolved_at).toBeTruthy();
    expect(await said(o.mine)).toContain(`🛵 @${f.business.agent.handle} has booked Fast Bikes to deliver your order.`);
    expect((await bizSaid(o.id)).at(-1)).toBe("🛵 Fast Bikes accepted the delivery.");
    expect(await (await actions()).jobCardAction(o.id)).toMatchObject({ status: "accepted", dropoff: { name: "Luca", address: expect.stringContaining("1 Work Street"), phone: "+44 7700 900123", instructions: "Reception" } });
    // The business's card says who's delivering it.
    as(f.business.agent.id);
    expect(await (await import("@/app/(app)/chats/order-actions")).orderCardAction(o.id)).toMatchObject({ job: { partner: "Fast Bikes", status: "accepted" }, courier: { name: "Fast Bikes" } });

    as(courier.id);
    expect(await (await actions()).jobAction(o.id, "delivered")).toEqual({ error: "Mark it picked up first." });
    expect(await (await actions()).jobAction(o.id, "picked_up", 20)).toEqual({});
    expect((await f.db.from("orders").select("status").eq("id", o.id).single()).data!.status).toBe("ready");
    expect((await jobTopic(o.id)).order_state).toBe("job_on_way");
    expect((await said(o.mine)).at(-1)).toMatch(/^🛵 Your order from @\S+ is on its way with Fast Bikes: arriving in about 20 minutes \(around \d\d:\d\d\)\.$/);
    expect(await (await actions()).jobAction(o.id, "delivered")).toEqual({});
    expect((await f.db.from("orders").select("status").eq("id", o.id).single()).data!.status).toBe("collected");
    expect((await jobTopic(o.id)).order_state).toBe("job_delivered");
    expect((await said(o.mine)).at(-1)).toBe("🏠 Your order was delivered. Enjoy!");
  });

  it("the courier can't take it: the business is told at once (and still has the order)", async () => {
    const o = await acceptedOrder();
    as(courier.id);
    expect(await (await actions()).jobAction(o.id, "decline")).toEqual({});
    expect((await jobTopic(o.id)).order_state).toBe("job_declined");
    expect((await bizSaid(o.id)).at(-1)).toBe(`⚠️ Fast Bikes can't take Luca's delivery. Deliver it yourself, or book another courier ("Courier booked?" on the order card).`);
    expect((await f.db.from("notices").select("text").eq("user_id", f.business.userId).order("created_at", { ascending: false }).limit(1).single()).data!.text).toContain("Fast Bikes can't take Luca's delivery");
    const order = (await f.db.from("orders").select("status, fulfilment").eq("id", o.id).single()).data!;
    expect(order.status).toBe("accepted");
    expect((order.fulfilment as { courier?: unknown }).courier).toBeUndefined();
  });

  it("not answered in 10 minutes: the business is told, and it's too late to accept", async () => {
    const o = await acceptedOrder();
    const { expireUnansweredJobs } = await import("@/lib/orders/jobs");
    expect(await expireUnansweredJobs(new Date(Date.now() + 11 * 60_000), f.business.agent.id)).toBe(1);
    expect((await jobTopic(o.id)).order_state).toBe("job_missed");
    expect((await bizSaid(o.id)).at(-1)).toBe(`⚠️ Fast Bikes didn't answer in 10 minutes. Deliver Luca's order yourself, or book another courier ("Courier booked?" on the order card).`);
    as(courier.id);
    expect(await (await actions()).jobAction(o.id, "accept")).toEqual({ error: "This job is no longer available." });
  });
});
