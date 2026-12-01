import { describe, expect, it } from "vitest";
import { HoursSchema, OrderingInput, UCP_VERSION, catalogProducts, fromMinor, lookupCatalog, orderableReason, productId, searchCatalog, toMinor, ucpAgentExtension, ucpProfile, variantId } from "@/lib/ordering/catalog";
import { groupItems, type PriceRow } from "@/lib/business/offerings-shared";

const G1 = "11111111-1111-4111-8111-111111111111", G2 = "22222222-2222-4222-8222-222222222222", G3 = "33333333-3333-4333-8333-333333333333", G4 = "44444444-4444-4444-8444-444444444444";
let n = 0;
const row = (p: Partial<PriceRow>): PriceRow => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, group_id: G1, kind: "product", category: "Pizza", item: "Margherita", variant: null, description: "Tomato, mozzarella, basil", tags: [],
  price_type: "fixed", price: 8.5, currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public",
  found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null, orderable: true, ...p,
});

describe("ordering catalogue (UCP)", () => {
  it("money in minor units, by the currency's own exponent", () => {
    expect(toMinor(8.5, "GBP")).toBe(850);
    expect(toMinor(1200, "JPY")).toBe(1200);
    expect(toMinor(0.1 + 0.2, "EUR")).toBe(30);
    expect(fromMinor(10000, "GBP")).toBe(100);
  });

  it("only fixed-price, visible items with every option priced can be ordered", () => {
    const [fixed] = groupItems([row({})]);
    expect(orderableReason(fixed)).toBeNull();
    expect(orderableReason(groupItems([row({ price_type: "from" })])[0])).toBe("Only items with a fixed price can be ordered.");
    expect(orderableReason(groupItems([row({ hidden: true })])[0])).toBe("Hidden items can't be ordered.");
    expect(orderableReason(groupItems([row({ price_type: "on_request", price: null })])[0])).toBe("Only items with a fixed price can be ordered.");
  });

  it("the public catalogue: orderable, public items only, options as variants, a hidden option left out", () => {
    const rows = [
      row({ group_id: G1, variant: "10-inch", price: 7.5, tags: ["Vegetarian"] }), row({ group_id: G1, variant: "12-inch", price: 8.5, tags: ["Vegetarian"] }), row({ group_id: G1, variant: "16-inch", price: 12, hidden: true }),
      row({ group_id: G2, item: "Tiramisù", category: "Desserts", description: null, price: 6 }),
      row({ group_id: G3, item: "Staff meal", visibility: "customers" }),
      row({ group_id: G4, item: "Lasagne", orderable: false }),
    ];
    const products = catalogProducts(rows, "https://agentme.test/u/sole");
    expect(products.map((p) => p.title)).toEqual(["Tiramisù", "Margherita"]);
    const pizza = products.find((p) => p.title === "Margherita")!;
    expect(pizza).toMatchObject({
      id: productId(G1), url: "https://agentme.test/u/sole", categories: [{ value: "Pizza" }], tags: ["Vegetarian"],
      price_range: { min: { amount: 750, currency: "GBP" }, max: { amount: 850, currency: "GBP" } },
      options: [{ name: "Option", values: [{ label: "10-inch" }, { label: "12-inch" }] }],
    });
    expect(pizza.variants.map((v) => [v.title, v.price.amount, v.availability.status])).toEqual([["10-inch", 750, "in_stock"], ["12-inch", 850, "in_stock"]]);
    expect(products.find((p) => p.title === "Tiramisù")!.description).toEqual({ plain: "Tiramisù" });
  });

  it("search by words, category and price; pages with a cursor", () => {
    const products = catalogProducts([
      row({ group_id: G1, item: "Margherita", price: 8.5 }), row({ group_id: G2, item: "Diavola", description: "Spicy salami", price: 10 }),
      row({ group_id: G3, item: "Tiramisù", category: "Desserts", price: 6 }),
    ], "u");
    expect(searchCatalog(products, { query: "spicy" }).products.map((p) => p.title)).toEqual(["Diavola"]);
    expect(searchCatalog(products, { query: "tiramisu" }).products.map((p) => p.title)).toEqual(["Tiramisù"]); // accents don't matter
    expect(searchCatalog(products, { filters: { categories: ["pizza"], price: { max: 900 } } }).products.map((p) => p.title)).toEqual(["Margherita"]);
    const first = searchCatalog(products, { pagination: { limit: 2 } });
    expect(first.pagination).toMatchObject({ has_next_page: true, total_count: 3, cursor: expect.any(String) });
    const second = searchCatalog(products, { pagination: { limit: 2, cursor: first.pagination.cursor } });
    expect(second.products).toHaveLength(1);
    expect(second.pagination.has_next_page).toBe(false);
  });

  it("lookup: a variant exactly, a product by its featured variant, unknown ids reported", () => {
    const rows = [row({ group_id: G1, variant: "10-inch", price: 7.5 }), row({ group_id: G1, variant: "12-inch", price: 8.5 })];
    const products = catalogProducts(rows, "u");
    const v12 = variantId(rows[1].id);
    const { products: found, missing } = lookupCatalog(products, [v12, productId(G1), productId(G4), "nonsense"]);
    expect(found).toHaveLength(1);
    expect(found[0].variants.map((v) => [v.title, v.inputs])).toEqual([["12-inch", [{ id: v12, match: "exact" }]], ["10-inch", [{ id: productId(G1), match: "featured" }]]]);
    expect(missing).toEqual([productId(G4), "nonsense"]);
  });

  it("the profile and the agent card extension follow UCP's shape", () => {
    const profile = ucpProfile("https://agentme.test/api/ucp/sole", "https://agentme.test/api/a2a/sole/.well-known/agent-card.json");
    expect(profile.ucp.version).toBe(UCP_VERSION);
    expect(profile.ucp.services["dev.ucp.shopping"].map((s) => s.transport)).toEqual(["rest", "a2a"]);
    expect(Object.keys(profile.ucp.capabilities)).toEqual(["dev.ucp.shopping.catalog.search", "dev.ucp.shopping.catalog.lookup"]);
    expect(profile.ucp.payment_handlers).toEqual({});
    expect(ucpAgentExtension("https://agentme.test/api/ucp/sole/.well-known/ucp")).toMatchObject({ uri: `https://ucp.dev/${UCP_VERSION}/specification/reference`, required: false, params: { profile: expect.stringContaining("/.well-known/ucp") } });
  });

  it("pickup hours and limits are checked", () => {
    expect(HoursSchema.safeParse({ mon: [["12:00", "15:00"], ["18:00", "23:00"]] }).success).toBe(true);
    expect(HoursSchema.safeParse({ mon: [["15:00", "12:00"]] }).success).toBe(false);
    expect(HoursSchema.safeParse({ mon: [["9", "12:00"]] }).success).toBe(false);
    expect(HoursSchema.safeParse({ mon: [["09:00", "10:00"], ["11:00", "12:00"], ["13:00", "14:00"]] }).success).toBe(false);
    expect(OrderingInput.safeParse({ enabled: true, notice_minutes: 20, min_order: 50, max_order: 20, hours: {}, contacts_only: false }).success).toBe(false);
  });
});
