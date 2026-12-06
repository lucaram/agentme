/**
 * Disconnecting Stripe: not while an order still needs the account; then the agent stops taking orders,
 * and reconnecting uses the same Stripe account (no new one). Disconnecting from inside Stripe does the
 * same and tells the business. A local server stands in for Stripe. Isolated business, deleted afterwards.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const auth = vi.hoisted(() => ({ agentId: "", role: "owner" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id, businessRole: auth.role } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// Face ID for important changes has its own tests (face-id.test.ts): here it was just confirmed.
vi.mock("@/lib/signin/face-id", () => ({ needsFaceId: async () => null }));

const SECRET = "whsec_test_agentme_disconnect";

describe.skipIf(!dbUp)("disconnecting Stripe (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let server: Server;
  const calls: string[] = [];
  const env = { base: process.env.STRIPE_API_BASE, key: process.env.STRIPE_SECRET_KEY, secret: process.env.STRIPE_WEBHOOK_SECRET };
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  let orderId: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`);
      res.setHeader("content-type", "application/json");
      if (req.method === "POST" && req.url === "/v2/core/account_links") return res.end(JSON.stringify({ object: "v2.core.account_link", url: "https://connect.stripe.com/setup/s/test" }));
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: "No route" } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    Object.assign(process.env, { STRIPE_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, STRIPE_SECRET_KEY: "sk_test_fake_agentme", STRIPE_WEBHOOK_SECRET: SECRET });
    f = await planBusinessFixture();
    auth.agentId = f.business.agent.id;
    const biz = f.business.agent.id;
    await f.db.from("business_stripe").insert({ agent_id: biz, stripe_account_id: ACCOUNT, charges_enabled: true, details_submitted: true });
    await f.db.from("business_ordering").upsert({ agent_id: biz, enabled: true });
    // An order being prepared (it still needs the account for a refund).
    const { data: mandate, error: mError } = await f.db.from("mandates").insert({ user_id: f.luca.agent.owner_id, contents: {}, hash: "test", nonce: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString(), merchant_agent_id: biz }).select("id").single();
    if (mError) throw mError;
    const { data: order, error } = await f.db.from("orders").insert({ business_agent_id: biz, buyer_user_id: f.luca.agent.owner_id, mandate_id: mandate!.id, status: "accepted", currency: "GBP", total_amount: 850, lines: [], fulfilment: { type: "pickup" }, stripe_account_id: ACCOUNT, payment_intent_id: "pi_test" }).select("id").single();
    if (error) throw error;
    orderId = order!.id;
  });
  afterAll(async () => {
    for (const [name, value] of [["STRIPE_API_BASE", env.base], ["STRIPE_SECRET_KEY", env.key], ["STRIPE_WEBHOOK_SECRET", env.secret]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await new Promise((resolve) => server.close(resolve));
    if (f) { await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id); await f.db.from("notices").delete().eq("user_id", f.business.userId); await f.cleanup(); }
  });

  const actions = () => import("@/app/(app)/business/ordering-actions");
  const stripe = () => import("@/lib/payments/stripe");
  const ordering = async () => (await f.db.from("business_ordering").select("enabled").eq("agent_id", f.business.agent.id).single()).data!.enabled;

  it("only the Owner can connect or disconnect Stripe (a Manager can't)", async () => {
    auth.role = "manager";
    const a = await actions();
    expect(await a.disconnectStripeAction()).toEqual({ error: "Only the Owner can connect or disconnect Stripe." });
    expect(await a.connectStripeAction()).toEqual({ error: "Only the Owner can connect or disconnect Stripe." });
    expect(await (await stripe()).businessStripe(f.business.agent.id)).toMatchObject({ stripe_account_id: ACCOUNT });
    auth.role = "owner";
  });

  it("not while an order still needs the account", async () => {
    expect(await (await actions()).disconnectStripeAction()).toEqual({ error: "1 order still needs your Stripe account (being paid, prepared or refunded). Finish or refund it in My Agent first." });
    expect(await (await stripe()).businessStripe(f.business.agent.id)).toMatchObject({ stripe_account_id: ACCOUNT });
  });

  it("then: the agent stops taking orders, and can't start again until Stripe is reconnected", async () => {
    await f.db.from("orders").update({ status: "collected" }).eq("id", orderId);
    expect(await (await actions()).disconnectStripeAction()).toEqual({});
    const s = await stripe();
    expect(await s.businessStripe(f.business.agent.id)).toBeNull();
    expect(await s.stripeDisconnected(f.business.agent.id)).toBe(true);
    expect(await ordering()).toBe(false);
    expect(await (await actions()).disconnectStripeAction()).toEqual({ error: "Stripe isn't connected." });
  });

  it("reconnecting uses the same Stripe account (no new one is created)", async () => {
    calls.length = 0;
    expect(await (await stripe()).onboardingLink(f.business.agent.id)).toBe("https://connect.stripe.com/setup/s/test");
    expect(calls).toEqual(["POST /v2/core/account_links"]);
    expect(await (await stripe()).businessStripe(f.business.agent.id)).toMatchObject({ stripe_account_id: ACCOUNT });
  });

  it("disconnected from inside Stripe: the same, and the business is told", async () => {
    await f.db.from("business_ordering").update({ enabled: true }).eq("agent_id", f.business.agent.id);
    const Stripe = (await import("stripe")).default;
    const payload = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, object: "event", api_version: "2026-11-18.endive", created: Math.floor(Date.now() / 1000), livemode: false, pending_webhooks: 1, request: null, type: "account.application.deauthorized", account: ACCOUNT, data: { object: { id: "ca_test", object: "application", name: "AGENTME" } } });
    const { POST } = await import("@/app/api/stripe/webhook/route");
    expect((await POST(new Request("http://localhost/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET }) } }))).status).toBe(200);
    expect(await (await stripe()).businessStripe(f.business.agent.id)).toBeNull();
    expect(await ordering()).toBe(false);
    const { data: notices } = await f.db.from("notices").select("text, kind, needs_action").eq("user_id", f.business.userId);
    expect(notices).toEqual([{ text: expect.stringMatching(/^Stripe was disconnected from AGENTME in your Stripe account/), kind: "stripe_disconnected", needs_action: true }]);
  });
});
