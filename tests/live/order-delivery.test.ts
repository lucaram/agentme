/**
 * Orders, part 5: delivery. Only verified accounts order; "pickup or delivery?" when a business does
 * both; your own address (private, in My addresses) inside its postcode districts; the delivery fee as
 * its own line in the signed approval and the payment; name, address and phone shared for that order
 * only and removed after 90 days; offers only if ticked, and withdrawable. A local server stands in for
 * Stripe, a software passkey for the phone, the test model reads the order. Isolated users, deleted afterwards.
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
vi.mock("@/lib/a2a/client", () => ({ sendAgentMessage: vi.fn(async () => ({ ok: true, text: "Yes.", data: null, state: "completed", taskId: crypto.randomUUID() })) }));

const WEBHOOK_SECRET = "whsec_test_agentme_delivery";
const middayZone = () => {
  for (let offset = -12; offset <= 14; offset++) {
    const zone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(new Date())) === 12) return zone;
  }
  throw new Error("no midday zone");
};

describe.skipIf(!dbUp)("ordering for delivery (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let server: Server;
  const env = { base: process.env.STRIPE_API_BASE, key: process.env.STRIPE_SECRET_KEY, secret: process.env.STRIPE_WEBHOOK_SECRET };
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  const checkouts: URLSearchParams[] = [];
  let phone: SoftAuthenticator;
  let at: string;
  let card: { id: string; content: string; metadata: unknown };
  let orderId: string;
  const addresses: Record<string, string> = {};

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const path = req.url ?? "";
        res.setHeader("content-type", "application/json");
        const reply = (body: unknown) => res.end(JSON.stringify(body));
        if (req.method === "POST" && path === "/v1/checkout/sessions") { checkouts.push(new URLSearchParams(raw)); const id = `cs_test_${crypto.randomUUID().replace(/-/g, "")}`; return reply({ id, object: "checkout.session", url: `https://checkout.stripe.com/c/pay/${id}` }); }
        if (req.method === "POST" && /\/expire$/.test(path)) return reply({ id: path.split("/")[4], object: "checkout.session", status: "expired" });
        if (req.method === "POST" && path === "/v1/refunds") return reply({ id: `re_${crypto.randomUUID().slice(0, 8)}`, object: "refund", status: "succeeded" });
        res.statusCode = 404;
        reply({ error: { message: `No route ${req.method} ${path}` } });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    Object.assign(process.env, { STRIPE_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, STRIPE_SECRET_KEY: "sk_test_fake_agentme", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET });

    f = await planBusinessFixture();
    at = `@${f.business.agent.handle}`;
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
    // Only opening hours (About): pickup follows them, and delivery follows pickup (the defaults).
    await f.db.from("agents").update({ business_info: { ...(f.business.agent.business_info as object), opening_hours: allWeek } }).eq("id", biz);
    await f.db.from("business_ordering").upsert({
      agent_id: biz, enabled: true, timezone: middayZone(), notice_minutes: 20,
      delivery: true, delivery_areas: ["SW1A", "SW1V"], delivery_fee: 250, delivery_min_order: 1500, delivery_notice_minutes: 30,
    });
    await f.db.from("business_stripe").upsert({ agent_id: biz, stripe_account_id: ACCOUNT, charges_enabled: true, details_submitted: true });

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

  const say = async (text: string) => {
    const { handleOwnerMessage } = await import("@/lib/coordination/orchestrator");
    await handleOwnerMessage({ userId: f.luca.agent.owner_id, agent: f.luca.agent, conversationId: f.myAgent, text });
  };
  const last = async () => (await f.db.from("messages").select("id, content, metadata").eq("conversation_id", f.myAgent).not("sender_agent_id", "is", null).order("created_at", { ascending: false }).limit(1).single()).data!;
  const meta = (m: { metadata: unknown }) => m.metadata as Record<string, unknown>;
  const as = (agentId: string) => { auth.agentId = agentId; };
  const addressActions = () => import("@/app/(app)/settings/addresses/actions");
  const addAddress = async (label: string, postcode: string) => {
    as(f.luca.agent.id);
    expect(await (await addressActions()).addAddressAction({ label, line1: `1 ${label} Street`, city: "London", postcode, phone: "+44 7700 900123", instructions: label === "Work" ? "Reception desk" : "" })).toEqual({});
    addresses[label] = (await f.db.from("user_addresses").select("id").eq("user_id", f.luca.agent.owner_id).eq("label", label).single()).data!.id;
  };

  it("asks for a verified phone first, then pickup or delivery, then an address", async () => {
    await say(`I'd like 2 margherita 12-inch from ${at}`);
    let m = await last();
    expect(meta(m)).toMatchObject({ kind: "order_ask", link: "/settings/privacy" });
    expect(m.content).toMatch(/^To order from @\S+, verify your phone number first/);

    await f.db.from("agent_identifiers").insert({ agent_id: f.luca.agent.id, kind: "phone", hash: crypto.randomUUID(), hint: "+44 •••• 0123" });
    await say("done");
    m = await last();
    expect(m.content).toBe(`Pickup or delivery? ${at} does both (delivery is £2.50).`);

    await say("delivery");
    m = await last();
    expect(meta(m)).toMatchObject({ kind: "order_ask", way: "delivery", link: "/settings/orders#addresses" });
    expect(m.content).toMatch(/^Where should @\S+ deliver it\? Add your address in Settings → Orders & payments/);
  });

  it("an address outside the business's districts: says so, and offers pickup", async () => {
    await addAddress("Home", "sw9 8ab");
    await say("done");
    const m = await last();
    expect(m.content).toBe(`${at} delivers only to SW1A, SW1V: Home (SW9 8AB) is outside that. Would you like to pick it up instead? If so, when?`);
    expect(meta(m).way).toBe("pickup");
  });

  it("delivery to an address in the area: the minimum for delivery, then a card (as soon as possible: a 15-minute window) with the fee and the address", async () => {
    await addAddress("Work", "SW1A 1AA");
    await say(`deliver a tiramisu from ${at} at 13:30`);
    expect((await last()).content).toBe(`${at}'s minimum for delivery is £15.00. Would you like to add something?`);

    await say(`deliver 2 margherita 12-inch from ${at}`);
    card = await last();
    expect(meta(card)).toMatchObject({
      kind: "order_draft", way: "delivery", asap: true, delivery_fee: 250, total: 1950, address_id: addresses.Work,
      lines: [{ title: "Margherita (12-inch)", quantity: 2, unit_amount: 850 }],
      addresses: [{ id: addresses.Home, label: "Home", in_area: false }, { id: addresses.Work, label: "Work", in_area: true }],
    });
    expect(String(meta(card).at_label)).toMatch(/^as soon as possible \(around \d\d:\d\d–\d\d:\d\d\)$/);
    expect(Date.parse(String(meta(card).until)) - Date.parse(String(meta(card).at))).toBe(15 * 60_000);
    expect(card.content).toBe(`🛒 Your order from Trattoria Sole: £19.50, delivered ${meta(card).at_label} to Work. Approve it with your passkey and pay, and I'll send it to ${at}.`);
  });

  it("approve & pay: only an address in the area; name, address, phone and the offers choice go into the signed approval; the fee is its own line", async () => {
    const chat = await import("@/app/(app)/chats/order-actions");
    as(f.luca.agent.id);
    expect(await chat.prepareOrderAction(card.id, { addressId: addresses.Home })).toEqual({ error: `${at} doesn't deliver to SW9 8AB.` });
    const prepared = await chat.prepareOrderAction(card.id, { addressId: addresses.Work, offers: true });
    if ("error" in prepared) throw new Error(prepared.error);
    const mandate = (await f.db.from("mandates").select("contents").eq("id", prepared.mandateId).single()).data!.contents as Record<string, unknown>;
    expect(mandate).toMatchObject({
      total_amount: 1950, fulfilment: { type: "delivery", district: "SW1A", asap: true, until: expect.any(String) },
      shared: { name: "Luca", phone: "+44 7700 900123", address: { line1: "1 Work Street", line2: "", city: "London", postcode: "SW1A 1AA", instructions: "Reception desk" }, offers: true },
      line_items: [{ title: "Margherita (12-inch)", quantity: 2 }, { title: "Delivery", quantity: 1, unit_amount: 250 }],
    });
    const placed = await chat.placeOrderAction(card.id, prepared.mandateId, phone.sign(prepared.options) as never);
    if ("error" in placed) throw new Error(placed.error);
    orderId = placed.orderId;
    const checkout = checkouts.at(-1)!;
    expect([checkout.get("line_items[1][price_data][product_data][name]"), checkout.get("line_items[1][price_data][unit_amount]")]).toEqual(["Delivery", "250"]);
    expect((await f.db.from("orders").select("total_amount, fulfilment, shared").eq("id", orderId).single()).data).toMatchObject({ total_amount: 1950, fulfilment: { type: "delivery", district: "SW1A" }, shared: { address: { postcode: "SW1A 1AA" } } });
  });

  it("a delivery approval with the wrong fee is refused", async () => {
    const { buildCartMandate } = await import("@/lib/mandates/cart");
    const store = await import("@/lib/mandates/store");
    const { placeOrder } = await import("@/lib/orders/lifecycle");
    const draft = meta(card) as { lines: never[]; at: string };
    const userId = f.luca.agent.owner_id;
    const mandate = buildCartMandate({
      orderId: crypto.randomUUID(), merchant: { agent_id: f.business.agent.id, handle: f.business.agent.handle, name: "Trattoria Sole" }, buyer: { agent_id: f.luca.agent.id }, currency: "GBP",
      lines: draft.lines, fulfilment: { type: "delivery", at: draft.at, asap: true, district: "SW1A" },
      shared: { name: "Luca", phone: "+44 7700 900123", address: { line1: "1 Work Street", line2: "", city: "London", postcode: "SW1A 1AA", instructions: "" } },
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    const created = await store.createMandate(userId, mandate);
    if ("error" in created) throw new Error(created.error);
    const options = await store.approvalOptions(userId, created.id);
    if ("error" in options) throw new Error(options.error);
    expect(await store.approveMandate(userId, created.id, phone.sign(options) as never)).toEqual({ ok: true });
    expect(await placeOrder({ userId, buyerAgentId: f.luca.agent.id, mandateId: created.id })).toEqual({ error: "The delivery fee has changed. Please check your order again." });
  });

  it("paid: offers recorded (they ticked it); the business sees a delivery; out for delivery → on its way", async () => {
    const Stripe = (await import("stripe")).default;
    const order = (await f.db.from("orders").select("id, checkout_session_id").eq("id", orderId).single()).data!;
    const payload = JSON.stringify({
      id: `evt_${crypto.randomUUID()}`, object: "event", api_version: "2026-11-18.endive", created: Math.floor(Date.now() / 1000), livemode: false, pending_webhooks: 1, request: null,
      type: "checkout.session.completed", account: ACCOUNT,
      data: { object: { id: order.checkout_session_id, object: "checkout.session", client_reference_id: order.id, payment_status: "paid", payment_intent: `pi_${order.id.slice(0, 8)}`, amount_total: 1950, currency: "gbp" } },
    });
    const { POST } = await import("@/app/api/stripe/webhook/route");
    expect((await POST(new Request("http://localhost/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }) } }))).status).toBe(200);
    expect((await f.db.from("marketing_consents").select("order_id").eq("user_id", f.luca.agent.owner_id).eq("business_agent_id", f.business.agent.id).single()).data).toEqual({ order_id: orderId });
    const notice = (await f.db.from("notices").select("text").eq("user_id", f.business.userId).single()).data!;
    expect(notice.text).toBe("🛒 New paid order for delivery to SW1A (£19.50) from Luca: accept within 15 minutes or it's refunded.");

    const orders = await import("@/app/(app)/orders/actions");
    as(f.business.agent.id);
    // Running a little late: 15 minutes more is accepted, and Luca is told the new window.
    const before = (await f.db.from("orders").select("fulfilment").eq("id", orderId).single()).data!.fulfilment as { at: string; until: string };
    expect(await orders.businessOrderAction(orderId, "accept", "", 15)).toEqual({});
    const after = (await f.db.from("orders").select("status, fulfilment").eq("id", orderId).single()).data!;
    expect(after).toMatchObject({ status: "accepted", fulfilment: { later: 15, asap: true } });
    const moved = after.fulfilment as { at: string; until: string };
    expect([Date.parse(moved.at) - Date.parse(before.at), Date.parse(moved.until) - Date.parse(before.until)]).toEqual([15 * 60_000, 15 * 60_000]);
    expect((await last()).content).toMatch(/^👍 @\S+ accepted your order\. They're running 15 minutes behind, so it'll now arrive \d\d:\d\d–\d\d:\d\d\. I'll tell you when it's on its way\.$/);
    expect(await orders.businessOrderAction(orderId, "ready")).toEqual({});
    const m = await last();
    expect(meta(m)).toMatchObject({ kind: "order_update", event: "ready" });
    expect(m.content).toBe(`🛵 Your order from ${at} is on its way.`);
    expect(await orders.businessOrderAction(orderId, "collected")).toEqual({});
    expect((await last()).content).toBe("🏠 Your order was delivered. Enjoy!");
  });

  it("after 90 days the address and phone are removed from the order and its approval (the name and offers choice stay)", async () => {
    const { removeOldDeliveryDetails } = await import("@/lib/orders/lifecycle");
    expect(await removeOldDeliveryDetails()).toBe(0);
    await f.db.from("orders").update({ created_at: new Date(Date.now() - 91 * 86_400_000).toISOString() }).eq("id", orderId);
    expect(await removeOldDeliveryDetails()).toBeGreaterThanOrEqual(1);
    const order = (await f.db.from("orders").select("shared, personal_removed_at, mandate_id").eq("id", orderId).single()).data!;
    expect(order.shared).toEqual({ name: "Luca", offers: true });
    expect(order.personal_removed_at).toBeTruthy();
    const mandate = (await f.db.from("mandates").select("contents").eq("id", order.mandate_id).single()).data!.contents as { shared: unknown };
    expect(mandate.shared).toEqual({ name: "Luca", offers: true });
  });

  it("My addresses: the default moves when it's removed; offers can be stopped", async () => {
    const actions = await addressActions();
    as(f.luca.agent.id);
    const rows = async () => (await f.db.from("user_addresses").select("label, is_default").eq("user_id", f.luca.agent.owner_id).order("created_at")).data;
    expect(await rows()).toEqual([{ label: "Home", is_default: true }, { label: "Work", is_default: false }]);
    expect(await actions.makeDefaultAddressAction(addresses.Work)).toEqual({});
    expect(await rows()).toEqual([{ label: "Home", is_default: false }, { label: "Work", is_default: true }]);
    expect(await actions.removeAddressAction(addresses.Work)).toEqual({});
    expect(await rows()).toEqual([{ label: "Home", is_default: true }]);
    expect(await actions.addAddressAction({ label: "Bad", line1: "x", city: "London", postcode: "nowhere", phone: "+44 7700 900123" })).toEqual({ error: "That doesn't look like a UK postcode." });
    expect(await actions.stopOffersAction(f.business.agent.id)).toEqual({});
    expect((await f.db.from("marketing_consents").select("user_id").eq("user_id", f.luca.agent.owner_id)).data).toEqual([]);
  });

  it("a business that doesn't deliver says so, and offers pickup", async () => {
    await f.db.from("business_ordering").update({ delivery: false }).eq("agent_id", f.business.agent.id);
    await say(`deliver 2 margherita 12-inch from ${at} at 13:30`);
    const m = await last();
    expect(m.content).toBe(`${at} doesn't deliver: it's pickup only. Would you like it for pickup? If so, when?`);
    expect(meta(m).way).toBe("pickup");
    await say("at 13:30");
    expect(meta(await last())).toMatchObject({ kind: "order_draft", way: "pickup", delivery_fee: 0, total: 1700 });
  });
});
