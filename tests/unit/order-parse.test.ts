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
    const parsed: OrderParse = { is_order: true, lines: [{ code: "V2", quantity: 2 }, { code: "v2", quantity: 1 }, { code: "v3", quantity: 99 }, { code: "v9", quantity: 1 }, { code: "v1", quantity: -4 }], unclear: [], not_found: [" anchovies "], pickup: "" };
    const r = resolveOrder(parsed, MENU);
    expect(r.lines).toEqual([
      { product_id: "p1", variant_id: "m12", title: "Margherita (12-inch)", quantity: 3, unit_amount: 850 },
      { product_id: "p2", variant_id: "t1", title: "Tiramisu", quantity: 20, unit_amount: 500 },
      { product_id: "p1", variant_id: "m10", title: "Margherita (10-inch)", quantity: 1, unit_amount: 750 },
    ]);
    expect(r.notFound).toEqual(["anchovies"]);
  });

  it("asks which one when an item has several options", () => {
    const r = resolveOrder({ is_order: true, lines: [], unclear: [{ said: "2 margheritas", codes: ["v1", "v2"] }, { said: "a tiramisu", codes: ["v3"] }], not_found: [], pickup: "" }, MENU);
    expect(r.unclear).toHaveLength(1);
    expect(unclearQuestion(r.unclear[0])).toBe("Which margheritas: 10-inch (£7.50) or 12-inch (£8.50)?");
  });

  it("the test stand-in reads simple orders", () => {
    expect(mockOrderParse("order 2 margherita 12-inch and a tiramisu at 19:00", MENU, "2026-12-04")).toEqual({
      is_order: true, lines: [{ code: "v2", quantity: 2 }, { code: "v3", quantity: 1 }], unclear: [], not_found: [], pickup: "2026-12-04T19:00",
    });
    const vague = mockOrderParse("I'd like 2 margheritas", MENU, "2026-12-04");
    expect(vague.unclear).toEqual([{ said: "Margherita", codes: ["v1", "v2"] }]);
    expect(vague.pickup).toBe("");
    expect(mockOrderParse("do you have tiramisu?", MENU, "2026-12-04").is_order).toBe(false);
  });
});
