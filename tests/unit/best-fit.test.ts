import { describe, expect, it } from "vitest";
import { bestOf, type CompareCell, type ComparePoint } from "@/lib/compare/comparison";

const businesses = [{ id: "a", handle: "bella", name: "Bella" }, { id: "b", handle: "napoli", name: "Napoli" }, { id: "c", handle: "sole", name: "Sole" }];
const price: ComparePoint = { label: "Margherita: price", kind: "price", question: "How much is a margherita?" };
const parking: ComparePoint = { label: "Parking", kind: "yes_no", question: "Do you have parking?" };
const priced = (id: string, number: number, extra: Partial<CompareCell> = {}): CompareCell => ({ business_id: id, point: 0, status: "answered", number, currency: "GBP", basis: "fixed", ...extra });
const yes = (id: string, answer: boolean, point = 1): CompareCell => ({ business_id: id, point, status: "answered", yes: answer });

describe("the best fit, decided from the answers (never guessed)", () => {
  it("the one cheapest fixed price", () => {
    expect(bestOf({ businesses, points: [price], cells: [priced("a", 7.5), priced("b", 8.9), priced("c", 9.5)] })?.handle).toBe("bella");
  });

  it("no clear winner: a tie, other currencies, or only 'from' prices", () => {
    expect(bestOf({ businesses, points: [price], cells: [priced("a", 7.5), priced("b", 7.5)] })).toBeNull();
    expect(bestOf({ businesses, points: [price], cells: [priced("a", 7.5), priced("b", 6, { currency: "EUR" })] })).toBeNull();
    expect(bestOf({ businesses, points: [price], cells: [priced("a", 5, { basis: "from" }), priced("b", 8)] })).toBeNull(); // only one ranked price, among two that fit
    expect(bestOf({ businesses, points: [price], cells: [priced("a", 7.5), { business_id: "b", point: 0, status: "timeout" }] })).toBeNull();
  });

  it("yes/no points first ('with parking'), then the cheapest of those", () => {
    const cells = [priced("a", 6), priced("b", 8.9), priced("c", 9.5), yes("a", false), yes("b", true), yes("c", true)];
    expect(bestOf({ businesses, points: [price, parking], cells })?.handle).toBe("napoli");
  });

  it("only yes/no points: the one that says yes", () => {
    const only = (cells: CompareCell[]) => bestOf({ businesses, points: [parking], cells });
    expect(only([yes("a", false, 0), yes("b", true, 0), yes("c", false, 0)])?.handle).toBe("napoli");
    expect(only([yes("a", true, 0), yes("b", true, 0)])).toBeNull();
  });
});
