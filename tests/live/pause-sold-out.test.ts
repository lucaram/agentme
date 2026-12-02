/**
 * Busy or out of something: "Sold out today" takes an item out of the catalogue until the business's
 * next day (a customer asking for it is told so, and an order card waiting with it can't be paid);
 * "Pause new orders" stops new orders for a while (customers' agents say when they're back) and ends by
 * itself or on "take orders again". Isolated users, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";
import { SoftAuthenticator } from "../helpers/soft-authenticator";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id, businessRole: agent.type === "business" ? "owner" : null } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/a2a/client", () => ({ sendAgentMessage: vi.fn(async () => ({ ok: true, text: "Yes.", data: null, state: "completed", taskId: crypto.randomUUID() })) }));

const middayZone = () => {
  for (let offset = -12; offset <= 14; offset++) {
    const zone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(new Date())) === 12) return zone;
  }
  throw new Error("no midday zone");
};

describe.skipIf(!dbUp)("sold out today, and pausing new orders (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let zone: string;
  let phone: SoftAuthenticator;
  const groups = { pizza: crypto.randomUUID(), cake: crypto.randomUUID() };
  beforeAll(async () => {
    f = await planBusinessFixture();
    zone = middayZone();
    const biz = f.business.agent.id;
    const base = { agent_id: biz, kind: "product", category: "Pizza", description: null, tags: [] as string[], price_type: "fixed", currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null };
    const { error } = await f.db.from("business_prices").insert([
      { ...base, group_id: groups.pizza, item: "Margherita", variant: null, price: 8.5 },
      { ...base, group_id: groups.cake, category: "Desserts", item: "Tiramisu", variant: null, price: 6 },
    ]);
    if (error) throw error;
    const allWeek = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["10:00", "23:00"]]]));
    await f.db.from("agents").update({ business_info: { ...(f.business.agent.business_info as object), opening_hours: allWeek } }).eq("id", biz);
    await f.db.from("business_ordering").upsert({ agent_id: biz, enabled: true, timezone: zone, notice_minutes: 20 });
    await f.db.from("business_stripe").upsert({ agent_id: biz, stripe_account_id: `acct_test${Math.random().toString(36).slice(2, 10)}`, charges_enabled: true, details_submitted: true });
    await f.db.from("agent_identifiers").insert({ agent_id: f.luca.agent.id, kind: "phone", hash: crypto.randomUUID(), hint: "+44 •••• 0123" });
    const { relyingParty, registrationOptions, registerPasskey } = await import("@/lib/passkeys/webauthn");
    const { rpID, origin } = relyingParty();
    phone = new SoftAuthenticator(rpID, origin);
    const options = await registrationOptions(f.luca.agent.owner_id, "@luca");
    if ("error" in options) throw new Error(options.error);
    expect(await registerPasskey(f.luca.agent.owner_id, phone.register(options) as never, "Phone")).toEqual({});
  });
  afterAll(async () => { if (f) { await f.db.from("orders").delete().eq("business_agent_id", f.business.agent.id); await f.cleanup(); } });

  const at = () => `@${f.business.agent.handle}`;
  const as = (agentId: string) => { auth.agentId = agentId; };
  const say = async (text: string) => {
    const { handleOwnerMessage } = await import("@/lib/coordination/orchestrator");
    await handleOwnerMessage({ userId: f.luca.agent.owner_id, agent: f.luca.agent, conversationId: f.myAgent, text });
  };
  const last = async () => (await f.db.from("messages").select("id, content, metadata").eq("conversation_id", f.myAgent).not("sender_agent_id", "is", null).order("created_at", { ascending: false }).limit(1).single()).data!;
  const catalog = async () => (await import("@/lib/ordering/store")).publicCatalog(f.business.agent.handle);
  const soldOut = async (group: string, value: boolean) => { as(f.business.agent.id); return (await import("@/app/(app)/business/actions")).setSoldOutAction(group, value); };
  const pause = async (choice: "30" | "60" | "tomorrow" | "resume") => { as(f.business.agent.id); return (await import("@/app/(app)/orders/actions")).pauseOrdersAction(choice); };
  let staleCard: string;

  it("sold out today: out of the catalogue until the business's next day; a customer asking for it is told so", async () => {
    // A card with tiramisu, made while it was still on sale.
    await say(`I'd like a tiramisu from ${at()} at 13:30`);
    staleCard = (await last()).id;
    expect(((await last()).metadata as { kind: string }).kind).toBe("order_draft");

    expect(await soldOut(groups.cake, true)).toEqual({});
    const { startOfNextDay } = await import("@/lib/ordering/pickup");
    const { data: rows } = await f.db.from("business_prices").select("sold_out_until").eq("group_id", groups.cake);
    expect(rows![0].sold_out_until && Date.parse(rows![0].sold_out_until)).toBe(startOfNextDay(new Date(), zone).getTime());
    const c = (await catalog())!;
    expect(c.products.map((p) => p.title)).toEqual(["Margherita"]);
    expect(c.soldOut.titles).toEqual(["Tiramisu"]);

    await say(`I'd like a tiramisu from ${at()} at 13:30`);
    expect((await last()).content).toBe(`Tiramisu is sold out today at ${at()}. Would you like something else?`);
    await say(`I'd like a margherita and a tiramisu from ${at()} at 13:30`);
    const card = await last();
    expect((card.metadata as { kind: string; lines: { title: string }[] })).toMatchObject({ kind: "order_draft", lines: [{ title: "Margherita" }] });
    expect(card.content).toMatch(/\(Tiramisu is sold out today at @\S+\. I left it out\.\)$/);
  });

  it("a card waiting with a sold-out item can't be paid; back on sale, it can", async () => {
    const chat = await import("@/app/(app)/chats/order-actions");
    as(f.luca.agent.id);
    expect(await chat.prepareOrderAction(staleCard)).toEqual({ error: "Tiramisu is sold out today. Ask me again for an up-to-date order." });
    expect(await soldOut(groups.cake, false)).toEqual({});
    expect((await catalog())!.products.map((p) => p.title).sort()).toEqual(["Margherita", "Tiramisu"]);
    as(f.luca.agent.id);
    expect(await chat.prepareOrderAction(staleCard)).toHaveProperty("mandateId");
  });

  it("pause new orders: customers' agents say when they're back; nothing can be placed; it ends on 'take orders again'", async () => {
    const r = await pause("30");
    expect(r.until && Math.round((Date.parse(r.until) - Date.now()) / 60_000)).toBe(30);
    const back = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(r.until!));
    await say(`I'd like a margherita from ${at()} at 13:30`);
    const m = await last();
    expect(m.content).toBe(`${at()} isn't taking new orders right now: they're back from ${back}. Ask me again then.`);
    expect((m.metadata as { kind: string }).kind).toBe("order_paused");
    // A card made before the pause can't be approved, and an approval made before can't be placed.
    const chat = await import("@/app/(app)/chats/order-actions");
    as(f.luca.agent.id);
    expect(await chat.prepareOrderAction(staleCard)).toEqual({ error: `${at()} has paused new orders for now. Please try again later.` });
    // Until tomorrow, then back now.
    const { startOfNextDay } = await import("@/lib/ordering/pickup");
    expect(Date.parse((await pause("tomorrow")).until!)).toBe(startOfNextDay(new Date(), zone).getTime());
    expect(await pause("resume")).toEqual({ until: null });
    expect((await catalog())!.settings.paused_until).toBeNull();
    await say(`I'd like a margherita from ${at()} at 13:30`);
    expect(((await last()).metadata as { kind: string }).kind).toBe("order_draft");
  });

  it("a pause that has ended is no pause; only a business can pause", async () => {
    await f.db.from("business_ordering").update({ paused_until: new Date(Date.now() - 60_000).toISOString() }).eq("agent_id", f.business.agent.id);
    expect((await catalog())!.settings.paused_until).toBeNull();
    as(f.luca.agent.id);
    expect(await (await import("@/app/(app)/orders/actions")).pauseOrdersAction("30")).toEqual({ error: "Not found." });
  });
});
