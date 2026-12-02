/**
 * Orders, part 3: payments on the business's own Stripe account. A business connects Stripe; an order
 * approved with a passkey is placed (mandate checked and used once, prices re-checked) and paid on the
 * business's account with no AGENTME fee; Stripe's signed notifications move it on; declined, cancelled
 * or unanswered orders are refunded in full. A local server stands in for Stripe's API (the real Stripe
 * library runs unchanged); a software passkey stands in for the phone. Isolated users, deleted afterwards.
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

type Call = { method: string; path: string; account: string | undefined; idempotency: string | undefined; body: URLSearchParams; json: Record<string, unknown> | null };
const WEBHOOK_SECRET = "whsec_test_agentme_secret";

describe.skipIf(!dbUp)("payments on the business's own Stripe account (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let server: Server;
  const calls: Call[] = [];
  const env = { base: process.env.STRIPE_API_BASE, key: process.env.STRIPE_SECRET_KEY, secret: process.env.STRIPE_WEBHOOK_SECRET };
  let phone: SoftAuthenticator;
  const groups = { pizza: crypto.randomUUID(), cake: crypto.randomUUID() };
  let variants: { pizza12: string; cake: string };
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const path = req.url ?? "";
        const v2 = path.startsWith("/v2/");
        calls.push({ method: req.method ?? "", path, account: req.headers["stripe-account"] as string | undefined, idempotency: req.headers["idempotency-key"] as string | undefined, body: v2 ? new URLSearchParams() : new URLSearchParams(raw), json: v2 && raw ? JSON.parse(raw) : null });
        res.setHeader("content-type", "application/json");
        const reply = (body: unknown) => res.end(JSON.stringify(body));
        // Accounts v2 (Stripe requires it for new Connect platforms): JSON in and out.
        const account = (status: string) => ({ id: ACCOUNT, object: "v2.core.account", configuration: { merchant: { applied: true, capabilities: { card_payments: { status, status_details: [] } } } } });
        if (req.method === "POST" && path === "/v2/core/accounts") return reply(account("restricted"));
        if (req.method === "POST" && path === "/v2/core/account_links") return reply({ object: "v2.core.account_link", url: "https://connect.stripe.com/setup/s/test" });
        if (req.method === "GET" && path.startsWith(`/v2/core/accounts/${ACCOUNT}`)) return reply(account("active"));
        if (req.method === "POST" && path === "/v1/checkout/sessions") { const id = `cs_test_${crypto.randomUUID().replace(/-/g, "")}`; return reply({ id, object: "checkout.session", url: `https://checkout.stripe.com/c/pay/${id}` }); }
        if (req.method === "POST" && /^\/v1\/checkout\/sessions\/[^/]+\/expire$/.test(path)) return reply({ id: path.split("/")[4], object: "checkout.session", status: "expired" });
        if (req.method === "POST" && path === "/v1/refunds") return reply({ id: `re_${crypto.randomUUID().slice(0, 8)}`, object: "refund", amount: 2300, status: "succeeded" });
        res.statusCode = 404;
        reply({ error: { message: `No route ${req.method} ${path}` } });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    Object.assign(process.env, { STRIPE_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, STRIPE_SECRET_KEY: "sk_test_fake_agentme", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET });

    f = await planBusinessFixture();
    const biz = f.business.agent.id;
    const base = { agent_id: biz, kind: "product", category: "Pizza", description: null, tags: [] as string[], price_type: "fixed", currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null, orderable: true };
    const { data: rows, error } = await f.db.from("business_prices").insert([
      { ...base, group_id: groups.pizza, item: "Margherita", variant: "10-inch", price: 7.5 },
      { ...base, group_id: groups.pizza, item: "Margherita", variant: "12-inch", price: 8.5 },
      { ...base, group_id: groups.cake, category: "Desserts", item: "Tiramisù", variant: null, price: 6 },
    ]).select("id, variant, item");
    if (error) throw error;
    variants = { pizza12: rows!.find((r) => r.variant === "12-inch")!.id, cake: rows!.find((r) => r.item === "Tiramisù")!.id };
    const allDay = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["00:00", "23:59"]]]));
    await f.db.from("business_ordering").upsert({ agent_id: biz, enabled: true, hours: allDay, pickup_same_as_opening: false });
    // Orders come only from verified accounts.
    await f.db.from("agent_identifiers").insert({ agent_id: f.luca.agent.id, kind: "phone", hash: crypto.randomUUID(), hint: "+44 •••• 0123" });

    // The buyer's passkey.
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
    await f?.db.from("orders").delete().eq("business_agent_id", f.business.agent.id);
    await f?.cleanup();
  });

  /** An approved order: a cart mandate for 2 × 12-inch Margherita + 1 Tiramisù (£23.00), signed with the passkey. */
  const approved = async (prices = { pizza: 850, cake: 600 }) => {
    const { buildCartMandate } = await import("@/lib/mandates/cart");
    const store = await import("@/lib/mandates/store");
    const userId = f.luca.agent.owner_id;
    const mandate = buildCartMandate({
      orderId: crypto.randomUUID(), merchant: { agent_id: f.business.agent.id, handle: f.business.agent.handle, name: "Trattoria" }, buyer: { agent_id: f.luca.agent.id }, currency: "GBP",
      lines: [
        { product_id: `gid://agentme/Product/${groups.pizza}`, variant_id: `gid://agentme/ProductVariant/${variants.pizza12}`, title: "Margherita (12-inch)", quantity: 2, unit_amount: prices.pizza },
        { product_id: `gid://agentme/Product/${groups.cake}`, variant_id: `gid://agentme/ProductVariant/${variants.cake}`, title: "Tiramisù", quantity: 1, unit_amount: prices.cake },
      ],
      fulfilment: { type: "pickup", at: new Date(Date.now() + 3_600_000).toISOString() }, shared: { name: "Luca" }, expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    const created = await store.createMandate(userId, mandate);
    if ("error" in created) throw new Error(created.error);
    const options = await store.approvalOptions(userId, created.id);
    if ("error" in options) throw new Error(options.error);
    expect(await store.approveMandate(userId, created.id, phone.sign(options) as never)).toEqual({ ok: true });
    return created.id;
  };
  const lib = async () => ({ orders: await import("@/lib/orders/lifecycle"), pay: await import("@/lib/payments/stripe"), webhook: (await import("@/app/api/stripe/webhook/route")).POST });
  const place = async (mandateId: string) => (await lib()).orders.placeOrder({ userId: f.luca.agent.owner_id, buyerAgentId: f.luca.agent.id, mandateId });
  /** A Stripe notification, signed with the webhook secret (or not). */
  const notify = async (event: Record<string, unknown>, sign = true) => {
    const Stripe = (await import("stripe")).default;
    const payload = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, object: "event", api_version: "2026-11-18.endive", created: Math.floor(Date.now() / 1000), livemode: false, pending_webhooks: 1, request: null, ...event });
    const header = sign ? Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }) : "t=1,v1=forged";
    return (await lib()).webhook(new Request("http://localhost/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": header } }));
  };
  const paidEvent = (order: { id: string; checkout_session_id: string | null }, p: { account?: string; amount?: number } = {}) => ({
    type: "checkout.session.completed", account: p.account ?? ACCOUNT,
    data: { object: { id: order.checkout_session_id, object: "checkout.session", client_reference_id: order.id, payment_status: "paid", payment_intent: `pi_${order.id.slice(0, 8)}`, amount_total: p.amount ?? 2300, currency: "gbp" } },
  });

  it("a business connects its own Stripe account (created once), and can take orders only when Stripe says it can take payments", async () => {
    const { pay } = await lib();
    calls.length = 0;
    expect(await pay.onboardingLink(f.business.agent.id)).toBe("https://connect.stripe.com/setup/s/test");
    const created = calls.find((c) => c.path === "/v2/core/accounts")!;
    expect(created.json).toMatchObject({ dashboard: "full", identity: { country: "gb" }, configuration: { merchant: { capabilities: { card_payments: { requested: true } } } }, defaults: { currency: "gbp", responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } } });
    expect(await pay.businessStripe(f.business.agent.id)).toEqual({ stripe_account_id: ACCOUNT, charges_enabled: false, details_submitted: false });
    // Again: the same account, a new link.
    await pay.onboardingLink(f.business.agent.id);
    expect(calls.filter((c) => c.path === "/v2/core/accounts")).toHaveLength(1);
    // Can't take payments yet: no orders.
    expect(await place(await approved())).toEqual({ error: "This business can't take payments right now." });
    // Coming back from Stripe's pages (or its "account updated" notification) brings our copy up to date.
    expect((await notify({ type: "account.updated", data: { object: { id: ACCOUNT, object: "account" } } })).status).toBe(200);
    expect(await pay.businessStripe(f.business.agent.id)).toMatchObject({ charges_enabled: true, details_submitted: true });
  });

  it("places an approved order: a payment page on the business's account, no AGENTME fee, the approval used once", async () => {
    calls.length = 0;
    const mandateId = await approved();
    const placed = await place(mandateId);
    if ("error" in placed) throw new Error(placed.error);
    expect(placed.paymentUrl).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const checkout = calls.find((c) => c.path === "/v1/checkout/sessions")!;
    expect(checkout.account).toBe(ACCOUNT); // on the business's own account
    expect(checkout.idempotency).toBe(`checkout-${placed.orderId}`);
    const body = Object.fromEntries(checkout.body);
    expect(body).toMatchObject({ mode: "payment", client_reference_id: placed.orderId, "line_items[0][quantity]": "2", "line_items[0][price_data][unit_amount]": "850", "line_items[0][price_data][currency]": "gbp", "line_items[1][price_data][unit_amount]": "600" });
    expect(Object.keys(body).some((k) => k.includes("application_fee"))).toBe(false); // AGENTME takes no fee
    const { orders } = await lib();
    expect(await orders.getOrder(placed.orderId)).toMatchObject({ status: "awaiting_payment", total_amount: 2300, stripe_account_id: ACCOUNT });
    // The same approval again: refused.
    expect(await place(mandateId)).toEqual({ error: "This approval was already used." });
    // An approval whose prices aren't the business's prices any more: refused (and not used up).
    expect(await place(await approved({ pizza: 800, cake: 600 }))).toEqual({ error: "Margherita (12-inch) has changed or isn't available. Please check your order again." });
  });

  it("Stripe's signed notification marks it paid (15 minutes to accept); forged, other-account and wrong-amount ones don't count", async () => {
    const { orders } = await lib();
    const placed = await place(await approved());
    if ("error" in placed) throw new Error(placed.error);
    const order = (await orders.getOrder(placed.orderId))!;
    expect((await notify(paidEvent(order), false)).status).toBe(400); // forged
    expect((await notify(paidEvent(order, { account: "acct_someoneelse" }))).status).toBe(200);
    expect((await orders.getOrder(order.id))!.status).toBe("awaiting_payment"); // another account's payment doesn't count
    expect((await notify(paidEvent(order))).status).toBe(200);
    const paid = (await orders.getOrder(order.id))!;
    expect(paid).toMatchObject({ status: "paid", payment_intent_id: `pi_${order.id.slice(0, 8)}` });
    expect(Date.parse(paid.accept_by!) - Date.parse(paid.paid_at!)).toBe(15 * 60_000);
    // Stripe sends it again: nothing changes.
    expect((await notify(paidEvent(order))).status).toBe(200);
    expect((await orders.getOrder(order.id))!.paid_at).toBe(paid.paid_at);

    // A payment for a different amount than the order: refunded and cancelled.
    calls.length = 0;
    const other = await place(await approved());
    if ("error" in other) throw new Error(other.error);
    await notify(paidEvent((await orders.getOrder(other.orderId))!, { amount: 100 }));
    expect(await orders.getOrder(other.orderId)).toMatchObject({ status: "cancelled", reason: "The payment didn't match the order.", refunded_at: expect.any(String) });
    expect(calls.find((c) => c.path === "/v1/refunds")).toMatchObject({ account: ACCOUNT, idempotency: `refund-${other.orderId}` });
  });

  it("the business accepts, marks ready and collected; declining refunds in full on its account", async () => {
    const { orders } = await lib();
    const biz = f.business.agent.id;
    const a = await place(await approved());
    if ("error" in a) throw new Error(a.error);
    await notify(paidEvent((await orders.getOrder(a.orderId))!));
    expect(await orders.markReady(a.orderId, biz)).toEqual({ error: "Accept the order first." });
    expect(await orders.acceptOrder(a.orderId, f.marco.agent.id)).toEqual({ error: "Not found." }); // not this business's order
    expect(await orders.acceptOrder(a.orderId, biz)).toEqual({});
    expect(await orders.cancelOrder(a.orderId, f.luca.agent.owner_id)).toEqual({ error: "The business has already accepted this order, so it can't be cancelled here. Contact the business." });
    expect(await orders.markReady(a.orderId, biz)).toEqual({});
    expect(await orders.markCollected(a.orderId, biz)).toEqual({});
    expect((await orders.getOrder(a.orderId))!.status).toBe("collected");

    calls.length = 0;
    const b = await place(await approved());
    if ("error" in b) throw new Error(b.error);
    await notify(paidEvent((await orders.getOrder(b.orderId))!));
    expect(await orders.declineOrder(b.orderId, biz, "Sold out of mozzarella")).toEqual({});
    expect(await orders.getOrder(b.orderId)).toMatchObject({ status: "declined", reason: "Sold out of mozzarella", refunded_at: expect.any(String), refunded_amount: 2300 });
    const refund = calls.find((c) => c.path === "/v1/refunds")!;
    expect(refund).toMatchObject({ account: ACCOUNT });
    expect(refund.body.get("payment_intent")).toBe(`pi_${b.orderId.slice(0, 8)}`);
    expect(await orders.acceptOrder(b.orderId, biz)).toEqual({ error: "This order can't be accepted now." });
  });

  it("the customer cancels before acceptance (refunded if paid); unanswered orders are refunded after 15 minutes", async () => {
    const { orders } = await lib();
    const buyer = f.luca.agent.owner_id;
    // Unpaid: the payment page is closed.
    const a = await place(await approved());
    if ("error" in a) throw new Error(a.error);
    calls.length = 0;
    expect(await orders.cancelOrder(a.orderId, buyer)).toEqual({});
    expect(calls.some((c) => /\/expire$/.test(c.path) && c.account === ACCOUNT)).toBe(true);
    // Paid anyway, after cancelling: it stays cancelled and is refunded.
    await notify(paidEvent((await orders.getOrder(a.orderId))!));
    expect(await orders.getOrder(a.orderId)).toMatchObject({ status: "cancelled", refunded_at: expect.any(String) });
    // Paid: refunded in full. Someone else can't cancel it.
    const b = await place(await approved());
    if ("error" in b) throw new Error(b.error);
    await notify(paidEvent((await orders.getOrder(b.orderId))!));
    expect(await orders.cancelOrder(b.orderId, f.marco.agent.owner_id)).toEqual({ error: "Not found." });
    expect(await orders.cancelOrder(b.orderId, buyer)).toEqual({});
    expect(await orders.getOrder(b.orderId)).toMatchObject({ status: "cancelled", refunded_at: expect.any(String) });
    // Not answered in 15 minutes: refunded by the sweeper.
    const c = await place(await approved());
    if ("error" in c) throw new Error(c.error);
    await notify(paidEvent((await orders.getOrder(c.orderId))!));
    await f.db.from("orders").update({ accept_by: new Date(Date.now() - 1000).toISOString() }).eq("id", c.orderId);
    expect(await orders.acceptOrder(c.orderId, f.business.agent.id)).toEqual({ error: "It's too late to accept this order: it's being refunded." });
    expect(await orders.expireUnaccepted()).toBeGreaterThanOrEqual(1);
    expect(await orders.getOrder(c.orderId)).toMatchObject({ status: "expired", reason: "The business didn't answer in time.", refunded_at: expect.any(String) });
  });
});
