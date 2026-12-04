import { describe, expect, it } from "vitest";
import { localToday, pickupLabel, pickupProblem, zonedToUtc } from "@/lib/ordering/pickup";
import { menuEntries, menuText, mockOrderParse, resolveOrder, unclearQuestion, type OrderParse } from "@/lib/ordering/order-parse";
import type { UcpProduct, UcpVariant } from "@/lib/ordering/catalog";

const variant = (id: string, title: string, amount: number, option?: string): UcpVariant => ({
  id, title, description: { plain: title }, price: { amount, currency: "GBP" }, availability: { available: true, status: "in_stock" },
  ...(option ? { options: [{ name: "Size", label: option }] } : {}),
});
const product = (id: string, title: string, category: string, variants: UcpVariant[]): UcpProduct => ({
  id, title, description: { plain: title }, url: "https://example.test", categories: [{ value: category }],
  price_range: { min: variants[0].price, max: variants[variants.length - 1].price }, variants,
});
const MENU = menuEntries([
  product("p1", "Margherita", "Pizza", [variant("m10", "10-inch", 750, "10-inch"), variant("m12", "12-inch", 850, "12-inch")]),
  product("p2", "Tiramisu", "Dessert", [variant("t1", "Tiramisu", 500)]),
]);

describe("pickup times, in the business's zone", () => {
  it("turns local wall-clock time into the right instant, winter and summer", () => {
    expect(zonedToUtc("2026-12-04T19:00", "Europe/London")?.toISOString()).toBe("2026-12-04T19:00:00.000Z");
    expect(zonedToUtc("2027-07-02T19:00", "Europe/London")?.toISOString()).toBe("2027-07-02T18:00:00.000Z");
    expect(zonedToUtc("2026-12-04T19:00", "Europe/Rome")?.toISOString()).toBe("2026-12-04T18:00:00.000Z");
  });
  it("refuses times that don't exist or aren't times", () => {
    expect(zonedToUtc("2027-03-28T01:30", "Europe/London")).toBeNull(); // the clocks jump 01:00 → 02:00
    expect(zonedToUtc("tonight", "Europe/London")).toBeNull();
    expect(zonedToUtc("2026-02-30T19:00", "Europe/London")).toBeNull();
  });
  it("knows today's date there", () => {
    expect(localToday(new Date("2026-12-04T23:30:00Z"), "Europe/London")).toBe("2026-12-04");
    expect(localToday(new Date("2026-12-04T23:30:00Z"), "Europe/Rome")).toBe("2026-12-05");
  });

  const settings = { hours: { fri: [["12:00", "15:00"], ["18:00", "22:00"]] as [string, string][], sat: [["18:00", "22:00"]] as [string, string][] }, notice_minutes: 20, timezone: "Europe/London" };
  const now = new Date("2026-12-04T18:50:00Z"); // Friday 18:50 in London
  const at = (local: string) => zonedToUtc(local, "Europe/London")!;

  it("accepts a time inside the hours with enough notice", () => {
    expect(pickupProblem(at("2026-12-04T19:30"), settings, now)).toBeNull();
    expect(pickupProblem(at("2026-12-05T18:00"), settings, now)).toBeNull();
  });
  it("explains what's wrong otherwise", () => {
    expect(pickupProblem(at("2026-12-04T19:00"), settings, now)).toBe("They need 20 minutes' notice: the earliest pickup is 19:10.");
    expect(pickupProblem(at("2026-12-04T23:00"), settings, now)).toBe("Pickup on Friday is 12:00–15:00 and 18:00–22:00.");
    expect(pickupProblem(at("2026-12-06T19:00"), settings, now)).toBe("They don't do pickups on Sunday (pickup days: Friday, Saturday).");
    expect(pickupProblem(at("2026-12-12T19:00"), settings, now)).toBe("You can order up to 7 days ahead.");
  });
  it("labels a pickup in the business's zone", () => {
    expect(pickupLabel(at("2026-12-04T19:00"), "Europe/London")).toBe("Fri 4 Dec, 19:00");
  });
});

describe("reading an order against the menu", () => {
  it("gives each variant a short code and a readable line", () => {
    expect(MENU.map((e) => e.code)).toEqual(["v1", "v2", "v3"]);
    expect(menuText(MENU)).toBe("v1 | Pizza › Margherita (10-inch) | £7.50\nv2 | Pizza › Margherita (12-inch) | £8.50\nv3 | Dessert › Tiramisu | £5.00");
  });

  it("maps codes to catalogue prices, merges repeats and bounds quantities", () => {
    const parsed: OrderParse = { is_order: true, fulfilment: "", lines: [{ code: "V2", quantity: 2 }, { code: "v2", quantity: 1 }, { code: "v3", quantity: 99 }, { code: "v9", quantity: 1 }, { code: "v1", quantity: -4 }], unclear: [], not_found: [" anchovies "], time: "" };
    const r = resolveOrder(parsed, MENU);
    expect(r.lines).toEqual([
      { product_id: "p1", variant_id: "m12", title: "Margherita (12-inch)", quantity: 3, unit_amount: 850 },
      { product_id: "p2", variant_id: "t1", title: "Tiramisu", quantity: 20, unit_amount: 500 },
      { product_id: "p1", variant_id: "m10", title: "Margherita (10-inch)", quantity: 1, unit_amount: 750 },
    ]);
    expect(r.notFound).toEqual(["anchovies"]);
  });

  it("asks which one when an item has several options", () => {
    const r = resolveOrder({ is_order: true, fulfilment: "", lines: [], unclear: [{ said: "2 margheritas", codes: ["v1", "v2"] }, { said: "a tiramisu", codes: ["v3"] }], not_found: [], time: "" }, MENU);
    expect(r.unclear).toHaveLength(1);
    expect(unclearQuestion(r.unclear[0])).toBe("Which margheritas: 10-inch (£7.50) or 12-inch (£8.50)?");
  });

  it("the test stand-in reads simple orders", () => {
    expect(mockOrderParse("order 2 margherita 12-inch and a tiramisu at 19:00", MENU, "2026-12-04")).toEqual({
      is_order: true, fulfilment: "", lines: [{ code: "v2", quantity: 2 }, { code: "v3", quantity: 1 }], unclear: [], not_found: [], time: "2026-12-04T19:00",
    });
    const vague = mockOrderParse("I'd like 2 margheritas", MENU, "2026-12-04");
    expect(vague.unclear).toEqual([{ said: "Margherita", codes: ["v1", "v2"] }]);
    expect(vague.time).toBe("");
    expect(mockOrderParse("do you have tiramisu?", MENU, "2026-12-04").is_order).toBe(false);
  });
});

describe("delivery", () => {
  it("reads postcodes and the districts a business delivers to", async () => {
    const { normalisePostcode, districtOf } = await import("@/lib/ordering/delivery");
    const { parseAreas } = await import("@/lib/ordering/catalog");
    expect(normalisePostcode("sw1a1aa")).toBe("SW1A 1AA");
    expect(normalisePostcode(" e1 6an ")).toBe("E1 6AN");
    expect(normalisePostcode("M60 1QD")).toBe("M60 1QD");
    expect(normalisePostcode("12345")).toBeNull();
    expect(districtOf("sw1a 1aa")).toBe("SW1A");
    expect(districtOf("nonsense")).toBeNull();
    expect(parseAreas("sw1a, SW1V e1;SW1A  12345")).toEqual({ areas: ["SW1A", "SW1V", "E1"], invalid: ["12345"] });
  });

  it("checks an address before it's saved", async () => {
    const { AddressInput } = await import("@/lib/ordering/delivery");
    const ok = AddressInput.safeParse({ label: "Home", line1: "1 High St", city: "London", postcode: "sw1a1aa", phone: "+44 7700 900123" });
    expect(ok.success && ok.data).toEqual({ label: "Home", line1: "1 High St", line2: "", city: "London", postcode: "SW1A 1AA", phone: "+44 7700 900123", instructions: "" });
    const bad = AddressInput.safeParse({ label: "Home", line1: "1 High St", city: "London", postcode: "nowhere", phone: "+44 7700 900123" });
    expect(bad.success ? null : bad.error.issues[0].message).toBe("That doesn't look like a UK postcode.");
    expect(AddressInput.safeParse({ label: "Home", line1: "1 High St", city: "London", postcode: "E1 6AN", phone: "call me" }).success).toBe(false);
  });

  it("the delivery fee is its own cart line, left out of the items' total", async () => {
    const { deliveryLine, isDeliveryLine, itemsTotal } = await import("@/lib/ordering/delivery");
    const { totalOf } = await import("@/lib/mandates/cart");
    const fee = deliveryLine("11111111-1111-4111-8111-111111111111", 250);
    expect(fee).toEqual({ product_id: "gid://agentme/Delivery/11111111-1111-4111-8111-111111111111", variant_id: "gid://agentme/Delivery/11111111-1111-4111-8111-111111111111/fee", title: "Delivery", quantity: 1, unit_amount: 250 });
    const lines = [{ product_id: "p1", variant_id: "gid://agentme/ProductVariant/x", title: "Margherita", quantity: 2, unit_amount: 850 }, fee];
    expect(isDeliveryLine(fee)).toBe(true);
    expect(itemsTotal(lines)).toBe(1700);
    expect(totalOf(lines)).toBe(1950);
  });

  it("delivery times have their own hours and notice, in delivery words", () => {
    const now = new Date("2026-12-04T18:50:00Z");
    const s = { hours: { fri: [["18:00", "22:00"]] as [string, string][] }, notice_minutes: 45, timezone: "Europe/London" };
    const at = (local: string) => zonedToUtc(local, "Europe/London")!;
    expect(pickupProblem(at("2026-12-04T19:20"), s, now, "delivery")).toBe("They need 45 minutes' notice: the earliest delivery is 19:35.");
    expect(pickupProblem(at("2026-12-05T19:20"), s, now, "delivery")).toBe("They don't deliver on Saturday (delivery days: Friday).");
    expect(pickupProblem(at("2026-12-04T22:30"), s, now, "delivery")).toBe("Delivery on Friday is 18:00–22:00.");
    expect(pickupProblem(at("2026-12-04T20:00"), s, now, "delivery")).toBeNull();
  });

  it("the test stand-in hears pickup or delivery (the latest said wins)", () => {
    expect(mockOrderParse("deliver 2 margherita 12-inch at 19:00", MENU, "2026-12-04").fulfilment).toBe("delivery");
    expect(mockOrderParse("I'd like a tiramisu for delivery\nactually I'll pick it up", MENU, "2026-12-04").fulfilment).toBe("pickup");
    expect(mockOrderParse("I'd like a tiramisu", MENU, "2026-12-04").fulfilment).toBe("");
  });

  it("a delivery approval asks for shipping and a phone; a pickup doesn't", async () => {
    const { buildCartMandate, mandateProblem } = await import("@/lib/mandates/cart");
    const base = { orderId: crypto.randomUUID(), merchant: { agent_id: null, handle: "sole", name: "Sole" }, buyer: { agent_id: null }, currency: "GBP", lines: [{ product_id: "p", variant_id: "v", title: "Pizza", quantity: 1, unit_amount: 900 }], expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const delivery = buildCartMandate({ ...base, fulfilment: { type: "delivery", at: "2026-12-04T19:00:00.000Z", district: "SW1A" }, shared: { name: "Luca", phone: "+44 7700 900123", address: { line1: "1 High St", line2: "", city: "London", postcode: "SW1A 1AA", instructions: "" } } });
    expect(delivery.contents.payment_request.options).toEqual({ request_payer_name: true, request_payer_email: false, request_payer_phone: true, request_shipping: true });
    expect(mandateProblem(delivery)).toBeNull();
    const pickup = buildCartMandate({ ...base, fulfilment: { type: "pickup", at: "2026-12-04T19:00:00.000Z" }, shared: { name: "Luca" } });
    expect(pickup.contents.payment_request.options).toMatchObject({ request_payer_phone: false, request_shipping: false });
  });
});

describe("the start of the business's next day", () => {
  it("is local midnight, daylight saving included", async () => {
    const { startOfNextDay } = await import("@/lib/ordering/pickup");
    expect(startOfNextDay(new Date("2026-12-04T22:30:00Z"), "Europe/London").toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(startOfNextDay(new Date("2026-12-04T23:30:00Z"), "Europe/Rome").toISOString()).toBe("2026-12-05T23:00:00.000Z"); // already the 5th in Rome
    expect(startOfNextDay(new Date("2027-03-27T12:00:00Z"), "Europe/London").toISOString()).toBe("2027-03-28T00:00:00.000Z"); // the clocks go forward at 01:00
    expect(startOfNextDay(new Date("2027-03-28T12:00:00Z"), "Europe/London").toISOString()).toBe("2027-03-28T23:00:00.000Z"); // BST
  });
});

describe("the postcode in a written address", () => {
  it("is found, tidied and gives its district", async () => {
    const { addressPostcode } = await import("@/lib/ordering/delivery");
    expect(addressPostcode("12 High Street, London sw1a1aa")).toEqual({ address: "12 High Street, London SW1A 1AA", postcode: "SW1A 1AA", district: "SW1A" });
    expect(addressPostcode("Unit 4, 1 Mill Lane, Manchester M60 1QD, UK")).toEqual({ address: "Unit 4, 1 Mill Lane, Manchester M60 1QD, UK", postcode: "M60 1QD", district: "M60" });
    expect(addressPostcode("12 High Street, Camden")).toEqual({ address: "12 High Street, Camden", postcode: null, district: null });
  });
});

describe("broad and partial requests", () => {
  const product2 = (id: string, title: string, category: string, price: number, description = title) => ({
    id, title, description: { plain: description }, url: "https://example.test", categories: [{ value: category }],
    price_range: { min: { amount: price, currency: "GBP" }, max: { amount: price, currency: "GBP" } },
    variants: [{ id: `${id}v`, title, description: { plain: description }, price: { amount: price, currency: "GBP" }, availability: { available: true, status: "in_stock" as const } }],
  });
  const INDIAN = menuEntries([
    product2("p1", "Tandoori Chicken Methi Masala", "Curries", 1550, "Grilled tandoori chicken with methi leaves."),
    product2("p2", "Old Delhi Butter Chicken", "Curries", 1300),
    product2("p3", "Chicken Briyani", "Briyani", 1195),
    product2("p4", "Butter Naan", "Breads", 325),
  ]);

  it("asks which one, listing the different items it could be", () => {
    const r = resolveOrder({ is_order: true, fulfilment: "", lines: [], unclear: [{ said: "chicken", codes: ["v1", "v2", "v3"] }], not_found: [], time: "" }, INDIAN);
    expect(unclearQuestion(r.unclear[0], "trattoria")).toBe("Which chicken would you like? @trattoria has:\n- Tandoori Chicken Methi Masala · £15.50\n- Old Delhi Butter Chicken · £13.00\n- Chicken Briyani · £11.95\nTell me which, or describe it.");
  });

  it("only one thing it could be: that's the item (with how many they said)", () => {
    const r = resolveOrder({ is_order: true, fulfilment: "", lines: [], unclear: [{ said: "2 naans", codes: ["v4"] }], not_found: [], time: "" }, INDIAN);
    expect(r.unclear).toEqual([]);
    expect(r.lines).toEqual([{ product_id: "p4", variant_id: "p4v", title: "Butter Naan", quantity: 2, unit_amount: 325 }]);
  });

  it("the model sees short descriptions too", () => {
    expect(menuText(INDIAN).split("\n")[0]).toBe("v1 | Curries › Tandoori Chicken Methi Masala | £15.50 | Grilled tandoori chicken with methi leaves.");
  });

  it("the test stand-in: a broad word is a question; the answer narrows it; nothing close is 'not found'", () => {
    expect(mockOrderParse("I want to order chicken from @trattoria", INDIAN, "2026-12-04").unclear).toEqual([{ said: "chicken", codes: ["v3", "v2", "v1"] }]);
    expect(mockOrderParse("I want to order chicken from @trattoria\nthe methi masala", INDIAN, "2026-12-04").lines).toEqual([{ code: "v1", quantity: 1 }]);
    expect(mockOrderParse("I want to order a t-shirt from @trattoria", INDIAN, "2026-12-04")).toMatchObject({ is_order: true, lines: [], unclear: [], not_found: ["a t-shirt"] });
  });
});

describe("asking about 'something …'", () => {
  it("reads naturally", () => {
    const veg = menuEntries([
      { id: "a", title: "Vegetable Briyani", description: { plain: "Vegetable Briyani" }, url: "", categories: [{ value: "Briyani" }], price_range: { min: { amount: 995, currency: "GBP" }, max: { amount: 995, currency: "GBP" } }, variants: [{ id: "av", title: "Vegetable Briyani", description: { plain: "" }, price: { amount: 995, currency: "GBP" }, availability: { available: true, status: "in_stock" } }] },
      { id: "b", title: "Paneer Tikka", description: { plain: "Paneer Tikka" }, url: "", categories: [{ value: "Starters" }], price_range: { min: { amount: 795, currency: "GBP" }, max: { amount: 795, currency: "GBP" } }, variants: [{ id: "bv", title: "Paneer Tikka", description: { plain: "" }, price: { amount: 795, currency: "GBP" }, availability: { available: true, status: "in_stock" } }] },
    ]);
    expect(unclearQuestion({ said: "something vegetarian", options: veg }, "rishi")).toBe("Here's what's vegetarian at @rishi:\n- Vegetable Briyani · £9.95\n- Paneer Tikka · £7.95\nWhich would you like?");
  });
});

describe("answering the question", () => {
  const item = (id: string, title: string, price: number) => ({ id, title, description: { plain: title }, url: "", categories: [{ value: "Menu" }], price_range: { min: { amount: price, currency: "GBP" }, max: { amount: price, currency: "GBP" } }, variants: [{ id: `${id}v`, title, description: { plain: title }, price: { amount: price, currency: "GBP" }, availability: { available: true, status: "in_stock" as const } }] });
  const NAANS = menuEntries([item("n1", "Plain Naan", 395), item("n2", "Garlic Naan", 450), item("n3", "Garlic Chilli Naan", 450), item("n4", "Cheese Garlic Naan", 550)]);
  const CHICKEN = menuEntries([item("c1", "Chicken Briyani", 1195), item("c2", "Old Delhi Butter Chicken", 1300), item("c3", "Chilli Chicken", 750)]);
  const titles = (xs: { label: string }[]) => xs.map((x) => x.label);

  it("picks the option the answer names, even said short", async () => {
    const { pickFromOptions } = await import("@/lib/ordering/order-parse");
    expect(titles(pickFromOptions("garlic", "naans", NAANS))).toEqual(["Garlic Naan"]);
    expect(titles(pickFromOptions("the butter one", "chicken", CHICKEN))).toEqual(["Old Delhi Butter Chicken"]);
    expect(titles(pickFromOptions("Chilli Chicken please", "chicken", CHICKEN))).toEqual(["Chilli Chicken"]);
  });

  it("several still fit: those (for a narrower question); none: the model's reading stands", async () => {
    const { pickFromOptions } = await import("@/lib/ordering/order-parse");
    expect(titles(pickFromOptions("cheese", "naans", NAANS))).toEqual(["Cheese Garlic Naan"]);
    expect(titles(pickFromOptions("chilli", "naans", NAANS))).toEqual(["Garlic Chilli Naan"]);
    expect(titles(pickFromOptions("something with garlic", "naans", NAANS))).toEqual(["Garlic Naan"]);
    expect(titles(pickFromOptions("chilli or cheese", "naans", NAANS)).sort()).toEqual(["Cheese Garlic Naan", "Garlic Chilli Naan"]);
    expect(pickFromOptions("yes", "naans", NAANS)).toEqual([]);
  });

  it("keeps how many they asked for", async () => {
    const { quantityFor } = await import("@/lib/ordering/order-parse");
    expect(quantityFor("naans", "2 naans from @rishi please, pickup at 20:00")).toBe(2);
    expect(quantityFor("2 naans", "whatever")).toBe(2);
    expect(quantityFor("chicken", "I'd like some chicken at 20:00")).toBe(1);
  });
});
