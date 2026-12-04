/**
 * Orders, part 4: ordering in My Agent. "I'd like 2 margheritas from @business" → one question at a time
 * (which size? what time?) → an order card → approved with the passkey → the payment page → Stripe says
 * paid → the business is told and accepts, marks it ready → the customer hears each step in My Agent.
 * A local server stands in for Stripe's API and a software passkey for the phone; the test model reads
 * the order. Isolated users, deleted afterwards.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";
import { SoftAuthenticator } from "../helpers/soft-authenticator";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id, businessRole: agent.type === "business" ? "owner" : null } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// A question (not an order) still goes to the business's agent: its answer is fixed here.
const asked = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock("@/lib/a2a/client", () => ({
  sendAgentMessage: vi.fn(async (opts: { text: string }) => { asked.texts.push(opts.text); return { ok: true, text: "Yes, we have tiramisù today.", data: null, state: "completed", taskId: crypto.randomUUID() }; }),
}));

const WEBHOOK_SECRET = "whsec_test_agentme_order_chat";

/** A fixed-offset zone where it's around midday now, so "at 13:30" is always later today and in the hours. */
const middayZone = () => {
  for (let offset = -12; offset <= 14; offset++) {
    const zone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`; // Etc/GMT-1 is UTC+1
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    if (hour === 12) return zone;
  }
  throw new Error("no midday zone");
};

describe.skipIf(!dbUp)("ordering in My Agent (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let server: Server;
  const env = { base: process.env.STRIPE_API_BASE, key: process.env.STRIPE_SECRET_KEY, secret: process.env.STRIPE_WEBHOOK_SECRET };
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  const checkouts: URLSearchParams[] = [];
  let phone: SoftAuthenticator;
  let zone: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const path = req.url ?? "";
        res.setHeader("content-type", "application/json");
        const reply = (body: unknown) => res.end(JSON.stringify(body));
        if (req.method === "POST" && path === "/v1/checkout/sessions") { checkouts.push(new URLSearchParams(raw)); const id = `cs_test_${crypto.randomUUID().replace(/-/g, "")}`; return reply({ id, object: "checkout.session", url: `https://checkout.stripe.com/c/pay/${id}` }); }
        if (req.method === "POST" && /^\/v1\/checkout\/sessions\/[^/]+\/expire$/.test(path)) return reply({ id: path.split("/")[4], object: "checkout.session", status: "expired" });
        if (req.method === "POST" && path === "/v1/refunds") return reply({ id: `re_${crypto.randomUUID().slice(0, 8)}`, object: "refund", status: "succeeded" });
        res.statusCode = 404;
        reply({ error: { message: `No route ${req.method} ${path}` } });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    Object.assign(process.env, { STRIPE_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, STRIPE_SECRET_KEY: "sk_test_fake_agentme", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET });

    f = await planBusinessFixture();
    zone = middayZone();
    const biz = f.business.agent.id;
    const group = { pizza: crypto.randomUUID(), cake: crypto.randomUUID() };
    const base = { agent_id: biz, kind: "product", category: "Pizza", description: null, tags: [] as string[], price_type: "fixed", currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null, orderable: true };
    const { error } = await f.db.from("business_prices").insert([
      { ...base, group_id: group.pizza, item: "Margherita", variant: "10-inch", price: 7.5 },
      { ...base, group_id: group.pizza, item: "Margherita", variant: "12-inch", price: 8.5 },
      { ...base, group_id: group.cake, category: "Desserts", item: "Tiramisu", variant: null, price: 6 },
    ]);
    if (error) throw error;
    const allWeek = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["10:00", "23:00"]]]));
    await f.db.from("business_ordering").upsert({ agent_id: biz, enabled: true, timezone: zone, notice_minutes: 20, hours: allWeek, pickup_same_as_opening: false });
    await f.db.from("business_stripe").upsert({ agent_id: biz, stripe_account_id: ACCOUNT, charges_enabled: true, details_submitted: true });
    await f.db.from("agent_identifiers").insert({ agent_id: f.luca.agent.id, kind: "phone", hash: crypto.randomUUID(), hint: "+44 •••• 0123" });

    const { relyingParty, registrationOptions, registerPasskey } = await import("@/lib/passkeys/webauthn");
    const { rpID, origin } = relyingParty();
    phone = new SoftAuthenticator(rpID, origin);
    const options = await registrationOptions(f.luca.agent.owner_id, "@luca");
    if ("error" in options) throw new Error(options.error);
    expect(await registerPasskey(f.luca.agent.owner_id, phone.register(options) as never, "Phone")).toEqual({});
  });
  afterAll(async () => {
    for (const [name, value] of [["STRIPE_API_BASE", env.base], ["STRIPE_SECRET_KEY", env.key], ["STRIPE_WEBHOOK_SECRET", env.secret]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await new Promise((resolve) => server.close(resolve));
    if (f) {
      await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id);
      await f.db.from("notices").delete().eq("user_id", f.business.userId);
      await f.cleanup();
    }
  });

  // Like the app: what Luca types goes into a My Agent topic (the first message starts it).
  let topic: string;
  const say = async (text: string) => {
    const { handleOwnerMessage } = await import("@/lib/coordination/orchestrator");
    const { withThread } = await import("@/lib/agents/thread-context");
    const { resolveThread } = await import("@/lib/agents/threads");
    topic ??= await resolveThread({ userId: f.luca.agent.owner_id, conversationId: f.myAgent, text });
    await withThread({ conversationId: f.myAgent, threadId: topic }, () => handleOwnerMessage({ userId: f.luca.agent.owner_id, agent: f.luca.agent, conversationId: f.myAgent, text }));
  };
  const thread = async (ownerId: string) => (await f.db.from("agent_threads").select("id, conversation_id, order_state, title").eq("order_id", orderId).eq("owner_id", ownerId).maybeSingle()).data;
  const last = async () => (await f.db.from("messages").select("id, content, metadata").eq("conversation_id", f.myAgent).not("sender_agent_id", "is", null).order("created_at", { ascending: false }).limit(1).single()).data!;
  const meta = (m: { metadata: unknown }) => m.metadata as Record<string, unknown>;
  const actions = async () => ({ chat: await import("@/app/(app)/chats/order-actions"), orders: await import("@/app/(app)/orders/actions") });
  const as = (agentId: string) => { auth.agentId = agentId; };
  let card: { id: string; content: string; metadata: unknown };
  let orderId: string;

  it("reads the order one question at a time (which size), keeps the time said, then an order card", async () => {
    const at = `@${f.business.agent.handle}`;
    await say(`I'd like 2 margheritas from ${at} at 13:30`);
    const m = await last();
    expect(meta(m)).toMatchObject({ kind: "order_ask", business_handle: f.business.agent.handle });
    expect(m.content).toBe("Which Margherita: 10-inch (£7.50) or 12-inch (£8.50)?");

    await say("12-inch");
    card = await last();
    expect(meta(card)).toMatchObject({
      kind: "order_draft", status: "draft", way: "pickup", delivery_fee: 0, currency: "GBP", total: 1700, share_name: "Luca",
      business: { agent_id: f.business.agent.id, handle: f.business.agent.handle, name: "Trattoria Sole" },
      lines: [{ title: "Margherita (12-inch)", quantity: 2, unit_amount: 850 }],
    });
    expect(String(meta(card).at_label)).toMatch(/, 13:30$/);
    expect(card.content).toBe(`🛒 Your order from Trattoria Sole: £17.00, pickup ${meta(card).at_label}. Approve it with your passkey and pay, and I'll send it to ${at}.`);
    // Nothing reached the business yet.
    expect(asked.texts).toEqual([]);
    expect((await f.db.from("orders").select("id").eq("business_agent_id", f.business.agent.id)).data).toEqual([]);
  });

  it("a question to the business is still just a question", async () => {
    await say(`Do you have tiramisu, @${f.business.agent.handle}?`);
    expect(asked.texts).toHaveLength(1);
    expect(meta(await last()).kind).not.toBe("order_draft");
  });

  it("only the person whose card it is can approve it", async () => {
    const { chat } = await actions();
    as(f.marco.agent.id);
    expect(await chat.prepareOrderAction(card.id)).toEqual({ error: "Not found." });
  });

  it("Approve & pay: the passkey signs the cart, the order is placed on the business's Stripe account, the card says so", async () => {
    const { chat } = await actions();
    as(f.luca.agent.id);
    const prepared = await chat.prepareOrderAction(card.id);
    if ("error" in prepared) throw new Error(prepared.error);
    const placed = await chat.placeOrderAction(card.id, prepared.mandateId, phone.sign(prepared.options) as never);
    if ("error" in placed) throw new Error(placed.error);
    expect(placed.paymentUrl).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    orderId = placed.orderId;
    expect(checkouts.at(-1)?.get("line_items[0][quantity]")).toBe("2");
    const order = (await f.db.from("orders").select("status, total_amount, shared, fulfilment, stripe_account_id").eq("id", orderId).single()).data!;
    expect(order).toMatchObject({ status: "awaiting_payment", total_amount: 1700, shared: { name: "Luca" }, stripe_account_id: ACCOUNT, fulfilment: { type: "pickup", at: meta(card).at } });
    const updated = (await f.db.from("messages").select("metadata").eq("id", card.id).single()).data!;
    expect(updated.metadata).toMatchObject({ status: "placed", order_id: orderId });
    // The topic follows the order, and Stripe sends Luca back to it.
    expect(await thread(f.luca.agent.owner_id)).toMatchObject({ id: topic, order_state: "order_paying" });
    expect(checkouts.at(-1)?.get("success_url")?.endsWith(`/chats/${f.myAgent}?t=${topic}&paid=${orderId}`)).toBe(true);
    expect(checkouts.at(-1)?.get("cancel_url")?.endsWith(`/chats/${f.myAgent}?t=${topic}&back=${orderId}`)).toBe(true);
    expect(updated.metadata).toMatchObject({ payment_url: placed.paymentUrl });
    // The live card: Luca's side only for Luca, nothing for anyone else.
    expect(await chat.orderCardAction(orderId)).toMatchObject({ side: "customer", status: "awaiting_payment", total: 1700, delivery: null });
    as(f.marco.agent.id);
    expect(await chat.orderCardAction(orderId)).toEqual({ error: "Not found." });
    as(f.luca.agent.id);
    // The same card can't be paid twice.
    expect(await chat.prepareOrderAction(card.id)).toEqual({ error: "This order was already placed." });
  });

  it("paid → the business is notified and accepts, then marks it ready; the customer hears each step in My Agent", async () => {
    const Stripe = (await import("stripe")).default;
    const order = (await f.db.from("orders").select("id, checkout_session_id").eq("id", orderId).single()).data!;
    const payload = JSON.stringify({
      id: `evt_${crypto.randomUUID()}`, object: "event", api_version: "2026-11-18.endive", created: Math.floor(Date.now() / 1000), livemode: false, pending_webhooks: 1, request: null,
      type: "checkout.session.completed", account: ACCOUNT,
      data: { object: { id: order.checkout_session_id, object: "checkout.session", client_reference_id: order.id, payment_status: "paid", payment_intent: `pi_${order.id.slice(0, 8)}`, amount_total: 1700, currency: "gbp" } },
    });
    const { POST } = await import("@/app/api/stripe/webhook/route");
    const res = await POST(new Request("http://localhost/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }) } }));
    expect(res.status).toBe(200);
    let m = await last();
    expect(meta(m)).toEqual({ kind: "order_update", order_id: orderId, event: "paid" });
    // In Luca's order topic, which is now waiting for the business.
    expect((await f.db.from("messages").select("thread_id").eq("id", m.id).single()).data!.thread_id).toBe(topic);
    expect(m.content).toContain("💳 Paid £17.00");
    expect((await thread(f.luca.agent.owner_id))!.order_state).toBe("order_waiting");
    // The business: its own topic in its My Agent, with the order card, under "Needs your attention".
    const biz = (await thread(f.business.userId))!;
    expect(biz).toMatchObject({ order_state: "order_to_accept" });
    expect(biz.title).toMatch(/^Order from Luca · pickup .+, 13:30$/);
    const { data: bizConv } = await f.db.from("conversations").select("kind, created_by").eq("id", biz.conversation_id).single();
    expect(bizConv).toEqual({ kind: "my_agent", created_by: f.business.userId });
    const received = (await f.db.from("messages").select("content, metadata, sender_agent_id").eq("thread_id", biz.id).single()).data!;
    expect(received.metadata).toEqual({ kind: "order_received", order_id: orderId });
    expect(received.sender_agent_id).toBe(f.business.agent.id);
    expect(received.content).toMatch(/^🛒 New order from Luca: 2 × Margherita \(12-inch\) · £17\.00 · pickup .+, 13:30\. Accept it by \d\d:\d\d, or the customer is refunded automatically\.$/);
    // The notification opens that topic, and stays pinned until the order is answered.
    const link = `/chats/${biz.conversation_id}?t=${biz.id}`;
    const notice = (await f.db.from("notices").select("text, link, kind, needs_action, area, resolved_at").eq("user_id", f.business.userId).single()).data!;
    expect(notice).toEqual({ text: "🛒 New paid order (£17.00) from Luca: accept within 15 minutes or it's refunded.", link, kind: "order", needs_action: true, area: "business", resolved_at: null });
    const { chat } = await actions();
    as(f.business.agent.id);
    expect(await chat.orderCardAction(orderId)).toMatchObject({ side: "business", status: "paid", name: "Luca", at_label: expect.stringMatching(/, 13:30$/), lines: [{ title: "Margherita (12-inch)", quantity: 2, amount: 1700 }] });

    const { orders } = await actions();
    // Only the business can move it on.
    as(f.luca.agent.id);
    expect(await orders.businessOrderAction(orderId, "accept")).toEqual({ error: "Not found." });
    as(f.business.agent.id);
    expect(await orders.businessOrderAction(orderId, "ready")).toEqual({ error: "Accept the order first." });
    expect(await orders.businessOrderAction(orderId, "accept")).toEqual({});
    m = await last();
    expect(meta(m)).toMatchObject({ kind: "order_update", event: "accepted" });
    expect(m.content).toBe(`👍 @${f.business.agent.handle} accepted your order: ready by 13:30. I'll tell you when it's ready.`);
    expect([(await thread(f.luca.agent.owner_id))!.order_state, (await thread(f.business.userId))!.order_state]).toEqual(["order_preparing", "order_preparing"]);
    expect((await f.db.from("notices").select("resolved_at").eq("user_id", f.business.userId).single()).data!.resolved_at).toBeTruthy();
    expect(await orders.businessOrderAction(orderId, "ready")).toEqual({});
    m = await last();
    expect(meta(m)).toMatchObject({ kind: "order_update", event: "ready" });
    expect(m.content).toContain("is ready to collect");
    expect(await orders.businessOrderAction(orderId, "collected")).toEqual({});
    expect((await f.db.from("orders").select("status").eq("id", orderId).single()).data!.status).toBe("collected");
    expect([(await thread(f.luca.agent.owner_id))!.order_state, (await thread(f.business.userId))!.order_state]).toEqual(["order_collected", "order_collected"]);
    m = await last();
    expect(meta(m)).toMatchObject({ kind: "order_update", event: "collected" });
    expect(m.content).toBe("🛍️ Your order was collected. Enjoy!");
  });

  it("no time said: as soon as possible (the business's time from now), shown before paying", async () => {
    topic = undefined as unknown as string;
    const before = Date.now();
    await say(`I'd like a tiramisu from @${f.business.agent.handle}`);
    const m = await last();
    expect(meta(m)).toMatchObject({ kind: "order_draft", way: "pickup", asap: true });
    const at = Date.parse(String(meta(m).at));
    // 20 minutes' notice, rounded up to 5 minutes.
    expect(at).toBeGreaterThanOrEqual(before + 20 * 60_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 25 * 60_000);
    expect(new Date(at).getUTCMinutes() % 5).toBe(0);
    expect(String(meta(m).at_label)).toMatch(/^as soon as possible \(around \d\d:\d\d\)$/);
    expect(m.content).toBe(`🛒 Your order from Trattoria Sole: £6.00, pickup ${meta(m).at_label}. Approve it with your passkey and pay, and I'll send it to @${f.business.agent.handle}.`);
  });

  it("a time without enough notice: the agent offers the earliest, and a yes makes the order", async () => {
    topic = undefined as unknown as string;
    const soon = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(Date.now() + 5 * 60_000));
    await say(`I'd like a tiramisu from @${f.business.agent.handle} at ${soon}`);
    let m = await last();
    expect(meta(m).kind).toBe("order_ask");
    expect(m.content).toMatch(/^They need 20 minutes' notice: the earliest pickup is \d\d:\d\d\. Shall I make it \w{3} \d+ \w{3}, \d\d:\d\d\? Or tell me another time\.$/);
    const offered = String(meta(m).suggest_at);
    await say("yes please");
    m = await last();
    expect(meta(m)).toMatchObject({ kind: "order_draft", at: offered });
    expect(meta(m).asap).toBeUndefined();
  });
});
