/**
 * The Orders part of a business's Customer dashboard, for one period (the dashboard's: UTC days): orders
 * received (paid), takings after refunds, how they ended (collected, delivered, refunded and why), how
 * fast the business accepts, pickup or delivery, best sellers, what's open right now, and for deliveries:
 * how long they take, how many arrive on time, the fees, where they go and who takes them. Pure; unit-tested.
 */
import { LATE_GRACE_MINUTES } from "@/lib/ordering/eta";

export type OrderForStats = {
  status: string; total_amount: number; currency: string; created_at: string; paid_at: string | null; accepted_at: string | null;
  refunded_at: string | null; refunded_amount: number | null; reason: string | null; payment_intent_id: string | null;
  fulfilment: { type?: string; at?: string; until?: string; eta?: string; district?: string; courier?: { own: boolean; name: string }; job?: { status: string } } | null;
  lines: { title: string; quantity: number; variant_id: string; unit_amount?: number }[] | null;
  /** When it was delivered or collected, and when the customer was told it was late. */
  closed_at?: string | null; late_customer_at?: string | null;
};

/** Deliveries in the period (null when there were none). */
export type DeliveryStats = {
  count: number;
  /** Typical (median) minutes from payment to delivered. */
  medianMinutes: number | null;
  /** Delivered with a promised time, and how many of those arrived late (after it, plus the grace minutes). */
  measured: number; late: number;
  /** Delivery fees, on deliveries that weren't refunded. */
  fees: number;
  /** Where they went: postcode districts only, most first (top 5). */
  areas: { district: string; count: number }[];
  /** Who delivered them: your staff, a courier partner on AGENTME, or a courier service by name. */
  by: { label: string; count: number }[];
};

export type OrderStats = {
  currency: string;
  received: number; previous: number;
  gross: number; refunds: number; takings: number; average: number;
  collected: number; delivered: number;
  refunded: { count: number; declined: number; expired: number; customer: number; other: number };
  open: { toAccept: number; preparing: number; ready: number };
  acceptRate: number | null; medianAcceptMinutes: number | null;
  pickup: number; delivery: number; unpaid: number;
  best: { title: string; quantity: number }[];
  daily: { day: string; orders: number }[];
  deliveries: DeliveryStats | null;
};

const OPEN = ["paid", "time_proposed", "accepted", "ready"];
const within = (iso: string | null, from: number, to: number) => Boolean(iso) && Date.parse(iso!) >= from && Date.parse(iso!) < to;
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

export function orderStats(orders: OrderForStats[], period: { start: string; end: string; days: number }, fallbackCurrency = "GBP"): OrderStats {
  const from = Date.parse(period.start), to = Date.parse(period.end), length = to - from;
  // Received = paid in the period (an order reaches the business only once it's paid).
  const paid = orders.filter((o) => within(o.paid_at, from, to));
  const previous = orders.filter((o) => within(o.paid_at, from - length, from)).length;
  const gross = paid.reduce((n, o) => n + o.total_amount, 0);
  const refundedOrders = paid.filter((o) => o.refunded_at);
  const refunds = refundedOrders.reduce((n, o) => n + (o.refunded_amount ?? o.total_amount), 0);
  const isDelivery = (o: OrderForStats) => o.fulfilment?.type === "delivery";
  const accepted = paid.filter((o) => o.accepted_at);
  const answered = paid.filter((o) => o.accepted_at || o.status === "declined" || o.status === "expired");
  // Best sellers: items in orders that weren't refunded (the delivery fee isn't an item).
  const sold = new Map<string, number>();
  for (const o of paid.filter((p) => !p.refunded_at)) for (const l of o.lines ?? []) if (!/^gid:\/\/agentme\/Delivery\//.test(l.variant_id)) sold.set(l.title, (sold.get(l.title) ?? 0) + l.quantity);
  const days = Array.from({ length: period.days }, (_, i) => new Date(from + i * 86_400_000).toISOString().slice(0, 10));
  return {
    currency: paid[0]?.currency ?? orders[0]?.currency ?? fallbackCurrency,
    received: paid.length, previous,
    gross, refunds, takings: gross - refunds, average: paid.length ? Math.round(gross / paid.length) : 0,
    collected: paid.filter((o) => o.status === "collected" && !isDelivery(o)).length,
    delivered: paid.filter((o) => o.status === "collected" && isDelivery(o)).length,
    refunded: {
      count: refundedOrders.length,
      declined: refundedOrders.filter((o) => o.status === "declined").length,
      expired: refundedOrders.filter((o) => o.status === "expired").length,
      customer: refundedOrders.filter((o) => o.status === "cancelled" && o.reason === "Cancelled by you.").length,
      other: refundedOrders.filter((o) => o.status === "cancelled" && o.reason !== "Cancelled by you.").length,
    },
    // Right now, whatever the period.
    open: { toAccept: orders.filter((o) => o.status === "paid").length, preparing: orders.filter((o) => o.status === "accepted").length, ready: orders.filter((o) => o.status === "ready").length },
    acceptRate: answered.length ? Math.round(accepted.length / answered.length * 100) : null,
    medianAcceptMinutes: (() => { const m = median(accepted.map((o) => (Date.parse(o.accepted_at!) - Date.parse(o.paid_at!)) / 60_000)); return m === null ? null : Math.max(1, Math.round(m)); })(),
    pickup: paid.filter((o) => !isDelivery(o)).length, delivery: paid.filter(isDelivery).length,
    // Payment pages opened in the period but never paid.
    unpaid: orders.filter((o) => !o.paid_at && !o.payment_intent_id && within(o.created_at, from, to) && !OPEN.includes(o.status) && o.status !== "awaiting_payment").length,
    best: [...sold].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([title, quantity]) => ({ title, quantity })),
    daily: days.map((day) => ({ day, orders: paid.filter((o) => o.paid_at!.slice(0, 10) === day).length })),
    deliveries: deliveryStats(paid.filter(isDelivery)),
  };
}

const isFee = (variantId: string) => variantId.startsWith("gid://agentme/Delivery/");
const ranked = (counts: Map<string, number>, limit = 5) => [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
const bump = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);

/** Deliveries paid in the period: time taken, on time or late (as the late alerts decide), fees, areas, couriers. */
export function deliveryStats(deliveries: OrderForStats[]): DeliveryStats | null {
  if (!deliveries.length) return null;
  const delivered = deliveries.filter((o) => o.status === "collected" && o.closed_at && o.paid_at);
  // Due: the time given when it went out, else the end of its window, else its time.
  const dueOf = (o: OrderForStats) => { const f = o.fulfilment ?? {}; const due = Date.parse(f.eta || f.until || f.at || ""); return Number.isNaN(due) ? null : due; };
  const timed = delivered.filter((o) => dueOf(o) !== null);
  const late = timed.filter((o) => o.late_customer_at || Date.parse(o.closed_at!) > dueOf(o)! + LATE_GRACE_MINUTES * 60_000).length;
  const areas = new Map<string, number>();
  for (const o of deliveries) if (o.fulfilment?.district) bump(areas, o.fulfilment.district);
  const by = new Map<string, number>();
  for (const o of delivered) {
    const f = o.fulfilment ?? {};
    const label = f.job?.status === "accepted" ? "Courier partner" : f.courier ? (f.courier.own ? "Your staff" : f.courier.name) : null;
    if (label) bump(by, label);
  }
  const m = median(delivered.map((o) => (Date.parse(o.closed_at!) - Date.parse(o.paid_at!)) / 60_000));
  return {
    count: deliveries.length,
    medianMinutes: m === null ? null : Math.max(1, Math.round(m)),
    measured: timed.length, late,
    fees: deliveries.filter((o) => !o.refunded_at).reduce((n, o) => n + (o.lines ?? []).filter((l) => isFee(l.variant_id)).reduce((k, l) => k + (l.unit_amount ?? 0) * l.quantity, 0), 0),
    areas: ranked(areas).map(([district, count]) => ({ district, count })),
    by: ranked(by).map(([label, count]) => ({ label, count })),
  };
}
