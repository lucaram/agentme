import { describe, expect, it } from "vitest";
import { businessArea, businessesNamed, namedBusiness, pickBusiness, wantsToOrder } from "@/lib/ordering/business-name";

const BUSINESSES = [
  { handle: "trattoria", display_name: "Trattoria Sole" },
  { handle: "trattoria_bx", display_name: "Trattoria Brixton" },
  { handle: "rishis", display_name: "Rishi's Indian Aroma" },
];

describe("ordering from a business named without its @", () => {
  it("recognises an order and the business named", () => {
    expect(wantsToOrder("I'd like some chicken from Trattoria")).toBe(true);
    expect(wantsToOrder("What time does Trattoria open?")).toBe(false);
    expect(namedBusiness("order some chicken from Trattoria")).toBe("trattoria");
    expect(namedBusiness("I'd like 2 naans from Rishi's Indian Aroma for pickup at 7")).toBe("rishi's indian aroma");
    expect(namedBusiness("I want a margherita from the Trattoria Sole please")).toBe("trattoria sole");
    expect(namedBusiness("deliver it at home")).toBeNull();
    expect(namedBusiness("pickup at 19:30")).toBeNull();
    expect(namedBusiness("order from @trattoria")).toBeNull(); // the @ is handled as before
  });

  it("finds the businesses a name could be (by handle, or whole words of the name)", () => {
    expect(businessesNamed("trattoria", BUSINESSES).map((b) => b.handle)).toEqual(["trattoria", "trattoria_bx"]);
    expect(businessesNamed("trattoria sole", BUSINESSES).map((b) => b.handle)).toEqual(["trattoria"]);
    expect(businessesNamed("rishi's indian aroma", BUSINESSES).map((b) => b.handle)).toEqual(["rishis"]);
    expect(businessesNamed("trat", BUSINESSES)).toEqual([]);
    expect(businessesNamed("pizza hut", BUSINESSES)).toEqual([]);
  });

  it("tells similar names apart by area", () => {
    expect(businessArea("1 Parliament Street, London SW1A 2AA")).toBe("London SW1A");
    expect(businessArea("12 High Street, Camden, London, UK")).toBe("London");
    expect(businessArea("Unit 4, Brixton Village")).toBe("Brixton Village");
    expect(businessArea("")).toBe("");
  });

  it("an answer picks one: by @handle, name, area or 'the second'; otherwise none", () => {
    const options = [{ ...BUSINESSES[0], area: "Camden" }, { ...BUSINESSES[1], area: "Brixton" }];
    expect(pickBusiness("@trattoria_bx", options)?.handle).toBe("trattoria_bx");
    expect(pickBusiness("the Camden one", options)?.handle).toBe("trattoria");
    expect(pickBusiness("Sole", options)?.handle).toBe("trattoria");
    expect(pickBusiness("the second", options)?.handle).toBe("trattoria_bx");
    expect(pickBusiness("2", options)?.handle).toBe("trattoria_bx");
    expect(pickBusiness("trattoria", options)).toBeNull();
  });
});

describe("the business's agent, when it takes orders", () => {
  it("points customers to ordering instead of saying it can't", async () => {
    const { BUSINESS_FAQ_SYSTEM, businessFaqSystem } = await import("@/lib/agents/prompts");
    expect(businessFaqSystem(false)).toBe(BUSINESS_FAQ_SYSTEM);
    const orders = businessFaqSystem(true);
    expect(orders).not.toBe(BUSINESS_FAQ_SYSTEM);
    expect(orders).toContain("This business takes orders through AGENTME");
    expect(orders).not.toContain("cannot take bookings, orders or payments");
  });
});
