import { describe, expect, it } from "vitest";
import { deliveryStats, orderStats, type OrderForStats } from "@/lib/orders/stats";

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

  it("deliveries: how long, on time or late, fees, where, and who took them", () => {
    const fee = (amount: number) => ({ title: "Delivery", quantity: 1, variant_id: "gid://agentme/Delivery/x/fee", unit_amount: amount });
    const d = deliveryStats([
      // 40 minutes, inside its window: on time; your staff.
      order({ paid: at(2, 18), closed_at: at(2, 18, 40), fulfilment: { type: "delivery", at: at(2, 18, 30), until: at(2, 18, 45), district: "E1", courier: { own: true, name: "Our driver" } }, lines: [fee(250)] }),
      // 70 minutes, 25 after its window (more than the 10-minute grace): late; a courier service.
      order({ paid: at(3, 19), closed_at: at(3, 20, 10), fulfilment: { type: "delivery", at: at(3, 19, 30), until: at(3, 19, 45), district: "E1", courier: { own: false, name: "Uber Direct" } }, lines: [fee(250)] }),
      // 50 minutes, 5 after the time it was given when it went out (within the grace): on time; the courier partner.
      order({ paid: at(4, 12), closed_at: at(4, 12, 50), fulfilment: { type: "delivery", at: at(4, 12, 30), until: at(4, 12, 40), eta: at(4, 12, 45), district: "N1", job: { status: "accepted" } }, lines: [fee(300)] }),
      // The customer was told it was late: late, whatever the times say.
      order({ paid: at(5, 12), closed_at: at(5, 12, 30), late_customer_at: at(5, 12, 25), fulfilment: { type: "delivery", at: at(5, 12, 30), district: "E2" }, lines: [fee(250)] }),
      // Refunded before it went out: counted, no fee, not timed.
      order({ paid: at(6, 12), status: "declined", refunded_at: at(6, 12, 5), fulfilment: { type: "delivery", at: at(6, 12, 30), district: "E1" }, lines: [fee(250)] }),
    ])!;
    expect(d.count).toBe(5);
    expect(d.medianMinutes).toBe(45); // 40, 70, 50, 30
    expect([d.measured, d.late]).toEqual([4, 2]);
    expect(d.fees).toBe(250 + 250 + 300 + 250);
    expect(d.areas).toEqual([{ district: "E1", count: 3 }, { district: "E2", count: 1 }, { district: "N1", count: 1 }]);
    expect(d.by).toEqual([{ label: "Courier partner", count: 1 }, { label: "Uber Direct", count: 1 }, { label: "Your staff", count: 1 }]);
    expect(deliveryStats([])).toBeNull();
    expect(s.deliveries?.count).toBe(1);
  });

  it("an empty period", () => {
    const empty = orderStats([], period);
    expect(empty).toMatchObject({ received: 0, takings: 0, average: 0, acceptRate: null, medianAcceptMinutes: null, best: [], currency: "GBP" });
    expect(empty.daily).toHaveLength(7);
  });
});
