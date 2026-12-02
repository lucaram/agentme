/**
 * Orders through your agent, part 1: a business chooses what can be ordered and its pickup hours, and
 * its catalogue is published for other agents through the Universal Commerce Protocol (profile, search,
 * lookup, product) and its A2A Agent Card. Isolated business, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id, businessRole: "owner" } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!dbUp)("ordering catalogue (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let handle = "";
  const groups = { pizza: crypto.randomUUID(), hire: crypto.randomUUID(), cake: crypto.randomUUID() };
  beforeAll(async () => {
    f = await planBusinessFixture();
    auth.agentId = f.business.agent.id;
    handle = f.business.agent.handle;
    const base = { agent_id: f.business.agent.id, kind: "product", category: "Pizza", description: null, tags: [] as string[], price_type: "fixed", currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null };
    const { error } = await f.db.from("business_prices").insert([
      { ...base, group_id: groups.pizza, item: "Margherita", variant: "10-inch", price: 7.5 },
      { ...base, group_id: groups.pizza, item: "Margherita", variant: "12-inch", price: 8.5 },
      { ...base, group_id: groups.hire, kind: "service", category: "Events", item: "Room hire", variant: null, price: 150, price_type: "from" },
      { ...base, group_id: groups.cake, category: "Desserts", item: "Tiramisù", variant: null, price: 6 },
    ]);
    if (error) throw error;
  });
  afterAll(async () => { await f?.cleanup(); });

  const routes = async () => ({
    profile: (await import("@/app/api/ucp/[handle]/.well-known/ucp/route")).GET,
    search: (await import("@/app/api/ucp/[handle]/catalog/search/route")).POST,
    lookup: (await import("@/app/api/ucp/[handle]/catalog/lookup/route")).POST,
    product: (await import("@/app/api/ucp/[handle]/catalog/product/route")).POST,
  });
  const ctx = () => ({ params: Promise.resolve({ handle }) });
  const post = (body: unknown) => new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const card = async () => {
    const { agentCardResponse } = await import("@/lib/a2a/server");
    return (await (await agentCardResponse(handle)).json()) as { capabilities: { extensions?: { uri: string; params?: { profile?: string } }[] } };
  };

  it("nothing is published until the business takes orders; only fixed-price items can be chosen; hours are needed", async () => {
    const r = await routes();
    expect((await r.profile(new Request("http://localhost/x"), ctx() as never)).status).toBe(404);
    expect((await card()).capabilities.extensions ?? []).toEqual([]);
    const actions = await import("@/app/(app)/business/ordering-actions");
    const settings = { enabled: true, pickup: true, notice_minutes: 20, min_order: 0, max_order: 100, hours: {}, contacts_only: false, delivery: false, delivery_areas: [], delivery_fee: 0, delivery_min_order: 0, delivery_notice_minutes: 45, delivery_hours: {}, pickup_same_as_opening: false, delivery_same_as_pickup: true, menu: "some" as const };
    expect(await actions.saveOrderingAction(settings)).toEqual({ error: "Choose at least one item customers can order first." });
    expect(await actions.setOrderableAction([groups.pizza, groups.hire, groups.cake], true)).toEqual({ skipped: 1 }); // "from £150" can't be ordered
    expect(await actions.saveOrderingAction(settings)).toEqual({ error: "Add your pickup hours first." });
    const withHours = { ...settings, hours: { fri: [["12:00", "15:00"], ["18:00", "22:00"]] as [string, string][] } };
    // Every order is paid when it's placed: no Stripe that can take payments, no orders.
    expect(await actions.saveOrderingAction(withHours)).toEqual({ error: "Connect Stripe first: every order is paid when it's placed." });
    await f.db.from("business_stripe").insert({ agent_id: f.business.agent.id, stripe_account_id: `acct_test${Math.random().toString(36).slice(2, 10)}`, charges_enabled: false });
    expect(await actions.saveOrderingAction(withHours)).toEqual({ error: "Connect Stripe first: every order is paid when it's placed." });
    await f.db.from("business_stripe").update({ charges_enabled: true }).eq("agent_id", f.business.agent.id);
    expect(await actions.saveOrderingAction(withHours)).toEqual({});
    const { data } = await f.db.from("business_ordering").select("*").eq("agent_id", f.business.agent.id).single();
    expect(data).toMatchObject({ enabled: true, max_order: 10000, currency: "GBP", hours: { fri: [["12:00", "15:00"], ["18:00", "22:00"]] } });
  });

  it("publishes a UCP profile, catalogue search, lookup and product, and the UCP extension on the Agent Card", async () => {
    const r = await routes();
    const profile = await (await r.profile(new Request("http://localhost/x"), ctx() as never)).json();
    expect(profile.ucp.services["dev.ucp.shopping"][0]).toMatchObject({ transport: "rest", endpoint: expect.stringContaining(`/api/ucp/${handle}`) });
    const search = await (await r.search(post({ query: "margherita" }), ctx() as never)).json();
    expect(search.ucp).toMatchObject({ version: "2026-08-25", status: "success" });
    expect(search.products.map((p: { title: string }) => p.title)).toEqual(["Margherita"]);
    expect(search.products[0].variants.map((v: { price: { amount: number } }) => v.price.amount)).toEqual([750, 850]);
    const all = await (await r.search(post({}), ctx() as never)).json();
    expect(all.products.map((p: { title: string }) => p.title).sort()).toEqual(["Margherita", "Tiramisù"]); // not the room hire
    const variant = search.products[0].variants[1].id;
    const lookup = await (await r.lookup(post({ ids: [variant, "gid://agentme/Product/00000000-0000-4000-8000-000000000000"] }), ctx() as never)).json();
    expect(lookup.products[0].variants).toEqual([expect.objectContaining({ title: "12-inch", inputs: [{ id: variant, match: "exact" }] })]);
    expect(lookup.messages).toEqual([expect.objectContaining({ type: "info", code: "not_found" })]);
    expect((await r.lookup(post({}), ctx() as never)).status).toBe(400);
    const product = await (await r.product(post({ id: search.products[0].id }), ctx() as never)).json();
    expect(product.product.title).toBe("Margherita");
    const unknown = await (await r.product(post({ id: "gid://agentme/Product/nope" }), ctx() as never)).json();
    expect(unknown.ucp.status).toBe("error");
    expect((await card()).capabilities.extensions).toEqual([expect.objectContaining({ uri: "https://ucp.dev/2026-08-25/specification/reference", params: expect.objectContaining({ profile: expect.stringContaining(`/api/ucp/${handle}/.well-known/ucp`) }) })]);
  });

  it("with nothing left to order, ordering switches off and the catalogue is gone", async () => {
    const actions = await import("@/app/(app)/business/ordering-actions");
    expect(await actions.setOrderableAction([groups.pizza, groups.cake], false)).toEqual({ skipped: 0 });
    expect((await f.db.from("business_ordering").select("enabled").eq("agent_id", f.business.agent.id).single()).data!.enabled).toBe(false);
    const r = await routes();
    expect((await r.search(post({}), ctx() as never)).status).toBe(404);
  });
});
