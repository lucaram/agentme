/**
 * Opening hours, once (About), used everywhere; and Orders as a checklist. About saves hours day by day
 * (plus the plain-text version your agent and public page use); untouched hours from the website stay the
 * website's; pickup follows the opening hours and delivery follows pickup unless set differently; and
 * "everything on your menu" can be ordered, new items included. Isolated business, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id, businessRole: "owner" } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), after: vi.fn() }));

const LUNCH_DINNER = [["12:00", "15:00"], ["18:00", "23:00"]] as [string, string][];
const TUE_SUN = Object.fromEntries(["tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, LUNCH_DINNER]));

describe.skipIf(!dbUp)("opening hours and the orders checklist (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  const groups = { pizza: crypto.randomUUID(), cake: crypto.randomUUID(), hire: crypto.randomUUID() };
  beforeAll(async () => {
    f = await planBusinessFixture();
    auth.agentId = f.business.agent.id;
    const base = { agent_id: f.business.agent.id, kind: "product", category: "Pizza", description: null, tags: [] as string[], price_type: "fixed", currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null };
    const { error } = await f.db.from("business_prices").insert([
      { ...base, group_id: groups.pizza, item: "Margherita", variant: null, price: 8.5 },
      { ...base, group_id: groups.hire, kind: "service", category: "Events", item: "Room hire", variant: null, price: 150, price_type: "from" },
    ]);
    if (error) throw error;
    await f.db.from("business_stripe").upsert({ agent_id: f.business.agent.id, stripe_account_id: `acct_test${Math.random().toString(36).slice(2, 10)}`, charges_enabled: true, details_submitted: true });
  });
  afterAll(async () => { await f?.cleanup(); });

  const about = async () => import("@/app/(app)/business/actions");
  const info = async () => (await f.db.from("agents").select("business_info").eq("id", f.business.agent.id).single()).data!.business_info as Record<string, unknown>;
  const form = (fields: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.set(k, v); return fd; };

  it("reads hours written in words (plain ones here; unusual ones by the model)", async () => {
    const { readHoursAction } = await about();
    expect(await readHoursAction("Tue–Sun 12:00–15:00 and 18:00–23:00. Closed Mondays.")).toEqual({ hours: { ...TUE_SUN, mon: [] } });
    expect((await readHoursAction("Please ring us")).hours).toBeNull();
  });

  it("About saves the hours day by day, with the words your agent and public page use", async () => {
    const { saveBusinessInfoAction } = await about();
    expect(await saveBusinessInfoAction(undefined, form({ about: "Family-run Italian.", opening_hours: JSON.stringify(TUE_SUN), opening_hours_was: "{}", hours_note: "Kitchen closes 30 minutes earlier.", hours_note_was: "", address: "", address_was: "" }))).toMatchObject({ saved: true });
    expect(await info()).toMatchObject({ opening_hours: TUE_SUN, hours_note: "Kitchen closes 30 minutes earlier.", hours: "Tue–Sun 12:00–15:00 and 18:00–23:00. Closed Monday. Kitchen closes 30 minutes earlier." });
    // A closing time before the opening time is refused.
    expect(await saveBusinessInfoAction(undefined, form({ about: "Family-run Italian.", opening_hours: JSON.stringify({ mon: [["15:00", "12:00"]] }), opening_hours_was: "{}" }))).toMatchObject({ error: expect.any(String) });
  });

  it("untouched hours (e.g. from the website, not read) aren't taken over by a save", async () => {
    const { saveBusinessInfoAction } = await about();
    const rest = { ...(await info()) };
    delete rest.opening_hours; delete rest.hours_note; delete rest.hours;
    await f.db.from("agents").update({ business_info: rest as never }).eq("id", f.business.agent.id);
    expect(await saveBusinessInfoAction(undefined, form({ about: "Family-run Italian, since 1990.", opening_hours: "{}", opening_hours_was: "{}", hours_note: "", hours_note_was: "" }))).toMatchObject({ saved: true });
    const saved = await info();
    expect(saved.opening_hours).toBeUndefined();
    expect(saved.about).toBe("Family-run Italian, since 1990.");
    // Put them back for the rest.
    await saveBusinessInfoAction(undefined, form({ about: "Family-run Italian.", opening_hours: JSON.stringify(TUE_SUN), opening_hours_was: "{}", hours_note: "", hours_note_was: "" }));
  });

  it("pickup follows the opening hours and delivery follows pickup, unless set differently", async () => {
    const { orderingOf } = await import("@/lib/ordering/store");
    const actions = await import("@/app/(app)/business/ordering-actions");
    const settings = { enabled: false, pickup: true, notice_minutes: 20, min_order: 0, max_order: 100, hours: {}, contacts_only: false, delivery: true, delivery_areas: ["SW1A"], delivery_fee: 2.5, delivery_min_order: 0, delivery_notice_minutes: 45, delivery_hours: {}, pickup_same_as_opening: true, delivery_same_as_pickup: true, menu: "all" as const };
    expect(await actions.saveOrderingAction(settings)).toEqual({});
    let s = await orderingOf(f.business.agent.id);
    expect([s.hours, s.delivery_hours]).toEqual([TUE_SUN, TUE_SUN]);
    // Different pickup hours (and delivery still following pickup).
    const lunch = { fri: [["12:00", "14:00"]] as [string, string][] };
    expect(await actions.saveOrderingAction({ ...settings, pickup_same_as_opening: false, hours: lunch })).toEqual({});
    s = await orderingOf(f.business.agent.id);
    expect([s.hours, s.delivery_hours, s.opening_hours]).toEqual([lunch, lunch, TUE_SUN]);
    // Different delivery hours.
    const evening = { sat: [["18:00", "21:00"]] as [string, string][] };
    expect(await actions.saveOrderingAction({ ...settings, delivery_same_as_pickup: false, delivery_hours: evening })).toEqual({});
    s = await orderingOf(f.business.agent.id);
    expect([s.hours, s.delivery_hours]).toEqual([TUE_SUN, evening]);
  });

  it("start taking orders: everything on the menu by default (new items too), checked like the checklist", async () => {
    const actions = await import("@/app/(app)/business/ordering-actions");
    const { publicCatalog } = await import("@/lib/ordering/store");
    const settings = { enabled: true, pickup: true, notice_minutes: 20, min_order: 0, max_order: 100, hours: {}, contacts_only: false, delivery: false, delivery_areas: [], delivery_fee: 0, delivery_min_order: 0, delivery_notice_minutes: 45, delivery_hours: {}, pickup_same_as_opening: true, delivery_same_as_pickup: true, menu: "all" as const };
    expect(await actions.saveOrderingAction(settings)).toEqual({});
    const titles = async () => (await publicCatalog(f.business.agent.handle))!.products.map((p) => p.title).sort();
    // Everything with a fixed price ("from £150" room hire can't be put in a basket), without ticking anything.
    expect(await titles()).toEqual(["Margherita"]);
    // A new item on the menu is orderable straight away.
    await f.db.from("business_prices").insert({ agent_id: f.business.agent.id, group_id: groups.cake, kind: "product", category: "Desserts", item: "Tiramisù", variant: null, description: null, tags: [], price_type: "fixed", price: 6, currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null });
    expect(await titles()).toEqual(["Margherita", "Tiramisù"]);
    // Only some items: only the ones chosen.
    expect(await actions.setOrderableAction([groups.cake], true)).toMatchObject({});
    expect(await actions.saveOrderingAction({ ...settings, menu: "some" })).toEqual({});
    expect(await titles()).toEqual(["Tiramisù"]);
    // The checklist's rules, on the server too: no opening hours → pickup "same as opening hours" can't start.
    const { patchBusinessInfo } = await import("@/lib/business/profile");
    await patchBusinessInfo(f.business.agent.id, { opening_hours: {} });
    expect(await actions.saveOrderingAction(settings)).toEqual({ error: "Add your opening hours in About first, or set different pickup hours." });
    expect(await actions.saveOrderingAction({ ...settings, pickup: false, delivery: true, delivery_areas: ["SW1A"] })).toEqual({ error: "Add your opening hours in About first, or set different delivery hours." });
  });
});
