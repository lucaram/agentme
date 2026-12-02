import { describe, expect, it } from "vitest";
import { orderStats, type OrderForStats } from "@/lib/orders/stats";

const period = { start: "2026-12-01T00:00:00.000Z", end: "2026-12-08T00:00:00.000Z", days: 7 };
let n = 0;
const order = (o: Partial<OrderForStats> & { paid?: string }): OrderForStats => ({
  status: "collected", total_amount: 1000, currency: "GBP", created_at: o.paid ?? "2026-12-02T12:00:00.000Z", paid_at: o.paid ?? null, accepted_at: null,
  refunded_at: null, refunded_amount: null, reason: null, payment_intent_id: o.paid ? `pi_${++n}` : null, fulfilment: { type: "pickup" },
  lines: [{ title: "Margherita", quantity: 1, variant_id: "gid://agentme/ProductVariant/a" }], ...o,
});
const at = (day: number, hh = 12, mm = 0) => `2026-12-0${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00.000Z`;

describe("the Orders dashboard", () => {
  const orders = [
    order({ paid: at(2), accepted_at: at(2, 12, 4), total_amount: 1700, lines: [{ title: "Margherita", quantity: 2, variant_id: "gid://agentme/ProductVariant/a" }] }),
    order({ paid: at(3), accepted_at: at(3, 12, 10), fulfilment: { type: "delivery" }, total_amount: 1950, lines: [{ title: "Tiramisu", quantity: 1, variant_id: "gid://agentme/ProductVariant/b" }, { title: "Delivery", quantity: 1, variant_id: "gid://agentme/Delivery/x/fee" }] }),
    order({ paid: at(3, 18), status: "declined", refunded_at: at(3, 18, 5), refunded_amount: 800, total_amount: 800, reason: "Sold out" }),
    order({ paid: at(4), status: "expired", refunded_at: at(4, 12, 16), total_amount: 600 }),
    order({ paid: at(5), status: "cancelled", reason: "Cancelled by you.", refunded_at: at(5, 12, 2), total_amount: 900 }),
    order({ paid: at(6), status: "paid" }),
    order({ paid: at(6, 13), status: "accepted", accepted_at: at(6, 13, 2) }),
    // Not in the period: the previous week, and an unpaid payment page.
    order({ paid: "2026-11-28T12:00:00.000Z" }),
    order({ status: "cancelled", created_at: at(5, 9), reason: "Not paid in time." }),
  ];
  const s = orderStats(orders, period);

  it("counts what was received and what it came to, after refunds", () => {
    expect([s.received, s.previous]).toEqual([7, 1]);
    expect([s.gross, s.refunds, s.takings, s.average]).toEqual([1700 + 1950 + 800 + 600 + 900 + 1000 + 1000, 800 + 600 + 900, 1700 + 1950 + 1000 + 1000, Math.round(7950 / 7)]);
  });

  it("how orders ended, and why some were refunded", () => {
    expect([s.collected, s.delivered]).toEqual([1, 1]);
    expect(s.refunded).toEqual({ count: 3, declined: 1, expired: 1, customer: 1, other: 0 });
    expect(s.open).toEqual({ toAccept: 1, preparing: 1, ready: 0 });
    expect(s.unpaid).toBe(1);
  });

  it("how fast the business accepts, and how often", () => {
    // Accepted 3 of 5 answered (declined and expired count; the cancelled and still-waiting ones don't).
    expect(s.acceptRate).toBe(60);
    expect(s.medianAcceptMinutes).toBe(4); // 4, 10 and 2 minutes
  });

  it("pickup or delivery, best sellers (not refunded; no delivery fee), and orders per day", () => {
    expect([s.pickup, s.delivery]).toEqual([6, 1]);
    expect(s.best).toEqual([{ title: "Margherita", quantity: 4 }, { title: "Tiramisu", quantity: 1 }]);
    expect(s.daily.map((d) => d.orders)).toEqual([0, 1, 2, 1, 1, 2, 0]);
  });

  it("an empty period", () => {
    const empty = orderStats([], period);
    expect(empty).toMatchObject({ received: 0, takings: 0, average: 0, acceptRate: null, medianAcceptMinutes: null, best: [], currency: "GBP" });
    expect(empty.daily).toHaveLength(7);
  });
});
