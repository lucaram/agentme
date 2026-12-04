/**
 * Order alerts businesses can't miss: a new order (and a courier job) also goes to the devices the
 * business turned alerts on for; 5 minutes before the deadline, a reminder (once); answering the order
 * resolves both. Delivery to devices is stubbed here (it goes through the browser's push service); what
 * is sent, to whom, and forgetting devices that have gone, is real. Isolated users, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const pushed = vi.hoisted(() => ({ calls: [] as { endpoint: string; payload: Record<string, unknown>; options: Record<string, unknown> }[], gone: new Set<string>() }));
vi.mock("web-push", () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: vi.fn(async (sub: { endpoint: string }, payload: string, options: Record<string, unknown>) => {
      if (pushed.gone.has(sub.endpoint)) throw Object.assign(new Error("Gone"), { statusCode: 410 });
      pushed.calls.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), options });
      return { statusCode: 201 };
    }),
  },
}));
const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({
  requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id } }; },
  getUser: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); return agent ? { id: agent.owner_id } : null; },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!dbUp)("order alerts (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  const env = { pub: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, priv: process.env.VAPID_PRIVATE_KEY };
  const ACCOUNT = `acct_test${Math.random().toString(36).slice(2, 10)}`;
  const phone = { endpoint: `https://push.example.test/send/${crypto.randomUUID()}`, keys: { p256dh: "BPhone-key", auth: "phone-auth" } };
  const laptop = { endpoint: `https://push.example.test/send/${crypto.randomUUID()}`, keys: { p256dh: "BLaptop-key", auth: "laptop-auth" } };
  beforeAll(async () => {
    Object.assign(process.env, { NEXT_PUBLIC_VAPID_PUBLIC_KEY: "test-public-key", VAPID_PRIVATE_KEY: "test-private-key" });
    f = await planBusinessFixture();
    await f.db.from("business_ordering").upsert({ agent_id: f.business.agent.id, enabled: true, timezone: "Etc/GMT" });
  });
  afterAll(async () => {
    for (const [name, value] of [["NEXT_PUBLIC_VAPID_PUBLIC_KEY", env.pub], ["VAPID_PRIVATE_KEY", env.priv]] as const) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    if (!f) return;
    await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id);
    await f.db.from("push_subscriptions").delete().in("user_id", [f.business.userId, f.luca.agent.owner_id]);
    await f.db.from("notices").delete().eq("user_id", f.business.userId);
    await f.cleanup();
  });
  const actions = () => import("@/app/(app)/alerts/actions");
  /** What the in-app alarm asks for (GET /api/alerts/orders). */
  const waiting = async () => (await (await import("@/app/api/alerts/orders/route")).GET()).json();
  const devices = async () => ((await f.db.from("push_subscriptions").select("endpoint").eq("user_id", f.business.userId)).data ?? []).map((d) => d.endpoint).sort();

  it("a device turns alerts on (only a real push address), and can turn them off", async () => {
    auth.agentId = f.business.agent.id;
    const a = await actions();
    expect(await a.saveDeviceAlertsAction({ endpoint: "http://insecure.example/x", keys: phone.keys }, null)).toEqual({ error: "This browser gave an alert address we can't use." });
    expect(await a.saveDeviceAlertsAction({ endpoint: phone.endpoint }, null)).toEqual({ error: "This browser gave an alert address we can't use." });
    expect(await a.saveDeviceAlertsAction(phone, "Phone")).toEqual({});
    expect(await a.saveDeviceAlertsAction(laptop, "Laptop")).toEqual({});
    expect(await a.saveDeviceAlertsAction(phone, "Phone")).toEqual({}); // the same device again: still one
    expect(await devices()).toEqual([phone.endpoint, laptop.endpoint].sort());
    // "Send a test": to both devices.
    pushed.calls.length = 0;
    expect(await a.testDeviceAlertAction()).toEqual({ sent: 2 });
    expect(pushed.calls[0].payload).toMatchObject({ title: "AGENTME", body: expect.stringContaining("Alerts are on"), url: "/business", tag: "test" });
  });

  it("a new paid order: pinned, and on every device (urgent, for 15 minutes); a device that's gone is forgotten", async () => {
    pushed.calls.length = 0;
    pushed.gone.add(laptop.endpoint);
    const { data: mandate } = await f.db.from("mandates").insert({ user_id: f.luca.agent.owner_id, contents: {}, hash: crypto.randomUUID(), nonce: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString(), merchant_agent_id: f.business.agent.id }).select("id").single();
    const { data: order } = await f.db.from("orders").insert({
      business_agent_id: f.business.agent.id, buyer_user_id: f.luca.agent.owner_id, buyer_agent_id: f.luca.agent.id, mandate_id: mandate!.id, status: "paid", currency: "GBP", total_amount: 1700,
      lines: [{ product_id: "p", variant_id: "v", title: "Margherita", quantity: 2, unit_amount: 850 }], fulfilment: { type: "pickup", at: new Date(Date.now() + 3_600_000).toISOString() }, shared: { name: "Luca" },
      stripe_account_id: ACCOUNT, payment_intent_id: `pi_${crypto.randomUUID().slice(0, 8)}`, paid_at: new Date().toISOString(), accept_by: new Date(Date.now() + 14 * 60_000).toISOString(),
    }).select("*").single();
    const { announce } = await import("@/lib/orders/notify");
    await announce(order as never, "paid");
    expect(pushed.calls).toHaveLength(1);
    expect(pushed.calls[0]).toMatchObject({ endpoint: phone.endpoint, payload: { title: "AGENTME", body: "🛒 New paid order (£17.00) from Luca: accept within 15 minutes or it's refunded.", url: expect.stringMatching(/^\/chats\/[0-9a-f-]{36}\?t=[0-9a-f-]{36}$/) }, options: { TTL: 900, urgency: "high" } });
    expect(await devices()).toEqual([phone.endpoint]);
    // The in-app alarm sees it.
    auth.agentId = f.business.agent.id;
    expect(((await waiting()) as { text: string }[]).map((a) => a.text)).toEqual(["🛒 New paid order (£17.00) from Luca: accept within 15 minutes or it's refunded."]);

    // 5 minutes left (10 minutes from now: a dev server running alongside, on the real clock, leaves it alone): a reminder, once.
    const later = new Date(Date.now() + 10 * 60_000);
    pushed.calls.length = 0;
    const { remindUnaccepted, acceptOrder } = await import("@/lib/orders/lifecycle");
    expect(await remindUnaccepted(later, f.business.agent.id)).toBe(1);
    expect(await remindUnaccepted(later, f.business.agent.id)).toBe(0);
    expect(pushed.calls.map((c) => c.payload.body)).toEqual(["⏰ 5 minutes left to accept Luca's order (£17.00), or the customer is refunded automatically."]);
    const open = async () => ((await f.db.from("notices").select("text").eq("user_id", f.business.userId).eq("needs_action", true).is("resolved_at", null)).data ?? []).map((n) => n.text);
    expect((await open()).sort()).toEqual(["⏰ 5 minutes left to accept Luca's order (£17.00), or the customer is refunded automatically.", "🛒 New paid order (£17.00) from Luca: accept within 15 minutes or it's refunded."].sort());
    // Accepted: both done.
    expect(await acceptOrder(order!.id, f.business.agent.id)).toEqual({});
    expect(await open()).toEqual([]);
    expect(await waiting()).toEqual([]);
  });

  it("only what a business must act on goes to devices", async () => {
    pushed.calls.length = 0;
    const { notify } = await import("@/lib/social/shared");
    await notify([f.business.userId], "business", "Your website was read again.", "/business", { kind: "info" });
    await notify([f.business.userId], "groups", "Someone asked to join.", null, { needsAction: true });
    expect(pushed.calls).toEqual([]);
  });
});
