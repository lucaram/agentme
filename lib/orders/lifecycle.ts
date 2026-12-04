import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { asJson } from "@/lib/data/json";
import { getRelationship } from "@/lib/data/agents";
import { describeRetry, hit } from "@/lib/limits";
import { publicCatalog } from "@/lib/ordering/store";
import { checkMandate, spendMandate } from "@/lib/mandates/store";
import type { CartLine } from "@/lib/mandates/cart";
import { businessStripe, createCheckout, expireCheckout, refundPayment } from "@/lib/payments/stripe";
import { announce } from "./notify";
import { hasVerifiedPhone } from "@/lib/ordering/buyer";
import { districtOf, isDeliveryLine, itemsTotal } from "@/lib/ordering/delivery";
import { pickupProblem, timesFor } from "@/lib/ordering/pickup";
import { orderingOf } from "@/lib/ordering/store";
import { courierFrom, type Courier } from "@/lib/ordering/courier";
import { roomFor } from "@/lib/ordering/capacity";
import { CONFIRM_WITHIN_MS, LATER_CHOICES, OUT_BY_MINUTES, SMALL_DELAY_MINUTES, lateness, later, refreshed, whenOf } from "@/lib/ordering/eta";

/**
 * An order's life: approved (a signed mandate, used once) → paid on the business's own Stripe account →
 * the business accepts within 15 minutes → ready → collected. Declined, cancelled before acceptance, or
 * not answered in time: refunded in full, automatically. Every step is one atomic status change, so two
 * people (or a retry) can never both move the same order.
 */
export const ACCEPT_WITHIN_MS = 15 * 60_000;

/** `time_proposed`: the business can do it only later than planned (more than 15 minutes), and the customer is asked (until accept_by). */
export type OrderStatus = "awaiting_payment" | "paid" | "time_proposed" | "accepted" | "ready" | "collected" | "declined" | "cancelled" | "expired";
/** How and when: `at` (to `until`, a delivery's window), `asap`, `later` (minutes the business added), and a later time `proposed`. */
export type Fulfilment = { type: string; at?: string; until?: string; asap?: boolean; later?: number; district?: string; proposed?: { at: string; until?: string; later?: number };
  /** A delivery on its way: arriving around `eta` (`eta_minutes` after it left). */
  eta?: string; eta_minutes?: number;
  /** Who's delivering it: own staff, or a courier service the business booked (with a tracking link). */
  courier?: Courier;
  /** A job offered to the business's courier partner on AGENTME (see lib/orders/jobs). */
  job?: Job };

/** A delivery job for a courier partner: offered (answer within 10 minutes), accepted, declined or missed. */
export type Job = { partner_id: string; status: "offered" | "accepted" | "declined" | "missed"; offered_at: string; answer_by: string };

/** "Arrives in about …" when a delivery goes out. */
export const ARRIVE_CHOICES = [10, 20, 30, 45, 60] as const;
export type OrderRow = {
  id: string; buyer_user_id: string | null; buyer_agent_id: string | null; business_agent_id: string; mandate_id: string; status: OrderStatus;
  currency: string; total_amount: number; lines: CartLine[]; fulfilment: Fulfilment; shared: OrderShared; personal_removed_at?: string | null;
  stripe_account_id: string; checkout_session_id: string | null; payment_intent_id: string | null; paid_at: string | null; accept_by: string | null;
  refund_id: string | null; refunded_at: string | null; reason: string | null; created_at: string; closed_at?: string | null;
  /** When each side was told the order is late (once each). */
  late_business_at?: string | null; late_customer_at?: string | null;
};

export type OrderShared = { name?: string; phone?: string; address?: { line1: string; line2: string; city: string; postcode: string; instructions: string }; offers?: boolean };

export async function getOrder(id: string): Promise<OrderRow | null> {
  const { data } = await adminClient().from("orders").select("*").eq("id", id).maybeSingle();
  return data as OrderRow | null;
}

/** Move an order from one of `from` to `to` (with more changes), only if it's still there: null if it wasn't. */
async function move(id: string, from: OrderStatus[], to: OrderStatus, patch: Record<string, unknown> = {}): Promise<OrderRow | null> {
  const { data } = await adminClient().from("orders").update({ status: to, updated_at: new Date().toISOString(), ...patch }).eq("id", id).in("status", from).select("*").maybeSingle();
  return data as OrderRow | null;
}

/**
 * Place an approved order: the mandate is checked in full (signed, unchanged, this buyer, used once),
 * the business must take orders and payments, and every line must still be in its catalogue at the
 * approved price. Then a payment page on the business's account. Nothing reaches the business until it's paid.
 */
export async function placeOrder(opts: { userId: string; buyerAgentId: string; mandateId: string; /** Where Stripe sends them back (an app path). */ returnTo?: string }): Promise<{ orderId: string; paymentUrl: string } | { error: string }> {
  const limit = await hit("ordersPerUser", opts.userId);
  if (!limit.allowed) return { error: `You've placed a lot of orders just now. Try again in ${describeRetry(limit.retryAfterSeconds)}.` };
  if (!(await hasVerifiedPhone(opts.buyerAgentId))) return { error: "Verify your phone number first (Settings → Privacy): businesses take orders only from verified accounts." };
  const { data: m } = await adminClient().from("mandates").select("merchant_agent_id, user_id").eq("id", opts.mandateId).maybeSingle();
  if (!m || m.user_id !== opts.userId || !m.merchant_agent_id) return { error: "This approval isn't yours." };
  const checked = await checkMandate(opts.mandateId, { buyerAgentId: opts.buyerAgentId, merchantAgentId: m.merchant_agent_id });
  if (!checked.ok) return { error: checked.reason };
  const mandate = checked.mandate;
  const catalog = await publicCatalog(mandate.merchant.handle);
  if (!catalog || catalog.agentId !== m.merchant_agent_id) return { error: "This business isn't taking orders right now." };
  if (catalog.settings.contacts_only && (await getRelationship(opts.buyerAgentId, catalog.agentId)) !== "accepted") return { error: "This business only takes orders from its contacts." };
  const account = await businessStripe(catalog.agentId);
  if (!account?.charges_enabled) return { error: "This business can't take payments right now." };
  const s = catalog.settings;
  if (s.paused_until) return { error: "This business has paused new orders for now. Please try again later." };
  // How it's fulfilled must be something the business does now: the time, and for a delivery the area and address.
  const f = mandate.fulfilment;
  if (f.type !== "pickup" && f.type !== "delivery") return { error: "This order can't be placed." };
  if (!(f.type === "delivery" ? s.delivery : s.pickup)) return { error: `This business doesn't do ${f.type === "delivery" ? "deliveries" : "pickups"} right now.` };
  // "As soon as possible" is from now; a chosen time must still work.
  const fresh = refreshed(f, f.type, timesFor(s, f.type).notice_minutes, new Date());
  const timeProblem = pickupProblem(new Date(fresh.at), timesFor(s, f.type), new Date(), f.type);
  if (timeProblem) return { error: timeProblem };
  // Room in that window ("as soon as possible" moves to the next with room; a chosen time doesn't move).
  const when = await roomFor(catalog.agentId, s, f.type, fresh);
  if (!when || (when.at !== fresh.at && !fresh.asap)) return { error: "That time is now fully booked. Please choose another time." };
  if (f.type === "delivery") {
    const address = mandate.shared.address;
    if (!address || !mandate.shared.phone || districtOf(address.postcode) !== f.district || !s.delivery_areas.includes(f.district)) return { error: "This business doesn't deliver to that address." };
  }
  // The approved prices must still be the business's prices (and the delivery fee its fee, on deliveries only).
  const variants = new Map(catalog.products.flatMap((p) => p.variants.map((v) => [v.id, v.price] as const)));
  const fees = mandate.line_items.filter(isDeliveryLine);
  if (fees.length > (f.type === "delivery" ? 1 : 0) || fees.some((l) => l.quantity !== 1 || l.unit_amount !== s.delivery_fee || l.variant_id !== `gid://agentme/Delivery/${catalog.agentId}/fee`)) return { error: "The delivery fee has changed. Please check your order again." };
  if (f.type === "delivery" && s.delivery_fee > 0 && !fees.length) return { error: "The delivery fee has changed. Please check your order again." };
  for (const line of mandate.line_items.filter((l) => !isDeliveryLine(l))) {
    if (catalog.soldOut.variants.includes(line.variant_id)) return { error: `${line.title} is sold out today.` };
    const price = variants.get(line.variant_id);
    if (!price || price.amount !== line.unit_amount || price.currency !== mandate.currency) return { error: `${line.title} has changed or isn't available. Please check your order again.` };
  }
  const items = itemsTotal(mandate.line_items);
  if (items < s.min_order || (f.type === "delivery" && items < s.delivery_min_order)) return { error: "The order is below the business's minimum." };
  if (mandate.total_amount > s.max_order) return { error: "The order is above the most this business accepts." };
  // The approval is used now, once: a second attempt with it is refused.
  if (!(await spendMandate(opts.mandateId))) return { error: "This approval was already used." };

  const { data: order, error } = await adminClient().from("orders").insert({
    buyer_user_id: opts.userId, buyer_agent_id: opts.buyerAgentId, business_agent_id: catalog.agentId, mandate_id: opts.mandateId,
    currency: mandate.currency, total_amount: mandate.total_amount, lines: asJson(mandate.line_items), fulfilment: asJson({ ...f, ...when }), shared: asJson(mandate.shared),
    stripe_account_id: account.stripe_account_id,
  }).select("id").single();
  if (error || !order) return { error: "Couldn't place the order. Please try again." };
  try {
    const session = await createCheckout({ id: order.id, stripe_account_id: account.stripe_account_id, currency: mandate.currency, lines: mandate.line_items, returnTo: opts.returnTo });
    // The payment page belongs to this order: without that link, a payment couldn't be matched, so no page.
    const { error: saved } = await adminClient().from("orders").update({ checkout_session_id: session.id, updated_at: new Date().toISOString() }).eq("id", order.id);
    if (saved || !session.url) {
      await expireCheckout(account.stripe_account_id, session.id);
      throw new Error(saved ? `Couldn't keep the payment page: ${saved.message}` : "No payment page");
    }
    return { orderId: order.id, paymentUrl: session.url };
  } catch (e) {
    console.error("checkout unavailable", e instanceof Error ? e.message : e);
    await move(order.id, ["awaiting_payment"], "cancelled", { reason: "Payment couldn't start.", closed_at: new Date().toISOString() });
    return { error: "Payment couldn't start. Please try again." };
  }
}

/**
 * Stripe says the payment page was paid. Only for the account, amount and currency we asked for (anything
 * else is refunded and cancelled). The business then has 15 minutes to accept.
 */
export async function markPaid(p: { orderId: string; sessionId: string; account: string | null; paymentIntentId: string | null; amount: number | null; currency: string | null }): Promise<OrderRow | null> {
  const order = await getOrder(p.orderId);
  if (!order || order.checkout_session_id !== p.sessionId || order.stripe_account_id !== p.account) return null;
  const now = Date.now();
  // Cancelled while the payment page was still open, then paid anyway: it stays cancelled, and is refunded.
  if (order.status === "cancelled" && !order.payment_intent_id && p.paymentIntentId) {
    const { data } = await adminClient().from("orders").update({ payment_intent_id: p.paymentIntentId, paid_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() }).eq("id", order.id).eq("status", "cancelled").is("payment_intent_id", null).select("*").maybeSingle();
    if (data) await refundOrder(data as unknown as OrderRow);
    return null;
  }
  // "As soon as possible": from when it was paid (the payment page may have taken a while).
  const way = order.fulfilment.type === "delivery" ? "delivery" : "pickup";
  const when = order.fulfilment.asap && order.fulfilment.at ? refreshed(whenOf(order.fulfilment)!, way, timesFor(await orderingOf(order.business_agent_id), way).notice_minutes, new Date(now)) : null;
  const paid = await move(order.id, ["awaiting_payment"], "paid", {
    paid_at: new Date(now).toISOString(), accept_by: new Date(now + ACCEPT_WITHIN_MS).toISOString(), payment_intent_id: p.paymentIntentId,
    ...(when && when.at !== order.fulfilment.at ? { fulfilment: asJson({ ...order.fulfilment, ...when }) } : {}),
  });
  if (!paid) return null;
  if (p.amount !== order.total_amount || (p.currency ?? "").toUpperCase() !== order.currency) {
    const refunded = await refundAndClose(paid, ["paid"], "cancelled", "The payment didn't match the order.");
    if (refunded) await announce(refunded, "refunded_mismatch");
    return refunded;
  }
  if (paid.shared.offers === true && paid.buyer_user_id) {
    await adminClient().from("marketing_consents").upsert({ user_id: paid.buyer_user_id, business_agent_id: paid.business_agent_id, order_id: paid.id, granted_at: new Date().toISOString() });
  }
  await announce(paid, "paid");
  return paid;
}

/** The payment page expired unpaid: the order is cancelled. */
export async function markUnpaid(orderId: string) {
  const closed = await move(orderId, ["awaiting_payment"], "cancelled", { reason: "Not paid in time.", closed_at: new Date().toISOString() });
  if (closed) await announce(closed, "unpaid");
  return closed;
}

/** Refund in full and close (a refund that fails is retried by the sweeper). */
async function refundAndClose(order: OrderRow, from: OrderStatus[], to: "declined" | "cancelled" | "expired", reason: string): Promise<OrderRow | null> {
  const closed = await move(order.id, from, to, { reason, closed_at: new Date().toISOString() });
  if (!closed) return null;
  return (await refundOrder(closed)) ?? closed;
}

export async function refundOrder(order: OrderRow): Promise<OrderRow | null> {
  if (!order.payment_intent_id || order.refunded_at) return null;
  try {
    const refund = await refundPayment({ id: order.id, stripe_account_id: order.stripe_account_id, payment_intent_id: order.payment_intent_id });
    const { data } = await adminClient().from("orders").update({ refund_id: refund.id, refunded_amount: refund.amount, refunded_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", order.id).is("refunded_at", null).select("*").maybeSingle();
    return data as OrderRow | null;
  } catch (e) {
    console.error("refund failed (will retry)", order.id, e instanceof Error ? e.message : e);
    return null;
  }
}

// ---------------------------------------------------------------- the business's side

/**
 * Accept, for the time planned or `laterMinutes` later. Up to 15 minutes later is accepted and the
 * customer told; more is a new time the customer is asked to OK (15 minutes, or it's cancelled and refunded).
 */
export const acceptOrder = (orderId: string, businessAgentId: string, laterMinutes = 0) => byBusiness(orderId, businessAgentId, async (o) => {
  if (o.accept_by && Date.parse(o.accept_by) < Date.now()) return { error: "It's too late to accept this order: it's being refunded." };
  if (laterMinutes !== 0 && !(LATER_CHOICES as readonly number[]).includes(laterMinutes)) return { error: "Choose how much later." };
  const when = whenOf(o.fulfilment);
  if (laterMinutes > SMALL_DELAY_MINUTES && when) {
    const proposed = later(when, laterMinutes);
    const asked = await move(o.id, ["paid"], "time_proposed", {
      fulfilment: asJson({ ...o.fulfilment, proposed: { at: proposed.at, ...(proposed.until ? { until: proposed.until } : {}), later: laterMinutes } }),
      accept_by: new Date(Date.now() + CONFIRM_WITHIN_MS).toISOString(),
    });
    if (!asked) return { error: "This order can't be accepted now." };
    await announce(asked, "time_proposed");
    return {};
  }
  const done = await move(o.id, ["paid"], "accepted", { accepted_at: new Date().toISOString(), ...(laterMinutes && when ? { fulfilment: asJson({ ...o.fulfilment, ...later(when, laterMinutes) }) } : {}) });
  if (!done) return { error: "This order can't be accepted now." };
  await announce(done, "accepted");
  await (await import("./jobs")).offerJob(done);
  return {};
});

export const declineOrder = (orderId: string, businessAgentId: string, reason: string) => byBusiness(orderId, businessAgentId, async (o) => {
  const done = await refundAndClose(o, ["paid"], "declined", reason.trim().slice(0, 300) || "The business couldn't take this order.");
  if (!done) return { error: "This order can't be declined now." };
  await announce(done, "declined");
  return {};
});

/**
 * A delivery's courier booked: own staff, or a service (Uber Direct, Deliveroo, a local courier…) with
 * a tracking link. The customer is told (unless it's own staff with nothing to track). Changeable until delivered.
 */
export const setCourier = (orderId: string, businessAgentId: string, input: { own?: boolean; name?: string; tracking_url?: string }) => byBusiness(orderId, businessAgentId, async (o) => {
  if (o.fulfilment.type !== "delivery") return { error: "Only a delivery has a courier." };
  const checked = courierFrom(input);
  if ("error" in checked) return checked;
  const { data } = await adminClient().from("orders").update({ fulfilment: asJson({ ...o.fulfilment, courier: checked.courier }), updated_at: new Date().toISOString() }).eq("id", o.id).in("status", ["accepted", "ready"]).select("*").maybeSingle();
  if (!data) return { error: "Accept the order first." };
  if (!checked.courier.own || checked.courier.tracking_url) await announce(data as unknown as OrderRow, "courier_booked");
  return {};
});

/**
 * A courier's update, as the business confirmed it (from a message it forwarded to its agent): who's
 * delivering, the tracking link, the arrival time, and whether it's been picked up. Picked up moves an
 * accepted order to "on its way"; otherwise the details are kept and the customer told.
 */
export async function applyCourierUpdate(orderId: string, businessAgentId: string, u: { courier: Courier | null; eta: string | null; pickedUp: boolean }): Promise<{ error?: string }> {
  return byBusiness(orderId, businessAgentId, async (o) => {
    if (o.fulfilment.type !== "delivery") return { error: "Only a delivery has a courier." };
    if (o.status !== "accepted" && o.status !== "ready") return { error: o.status === "collected" ? "This order was already delivered." : "Accept the order first." };
    const etaMinutes = u.eta ? Math.max(1, Math.round((Date.parse(u.eta) - Date.now()) / 60_000)) : 0;
    const fulfilment = asJson({ ...o.fulfilment, ...(u.courier ? { courier: u.courier } : {}), ...(u.eta ? { eta: u.eta, eta_minutes: etaMinutes } : {}) });
    if (u.pickedUp && o.status === "accepted") {
      const done = await move(o.id, ["accepted"], "ready", { ready_at: new Date().toISOString(), fulfilment });
      if (!done) return { error: "This order changed: look at it again." };
      await announce(done, "ready");
      return {};
    }
    const { data } = await adminClient().from("orders").update({ fulfilment, updated_at: new Date().toISOString() }).eq("id", o.id).in("status", ["accepted", "ready"]).select("*").maybeSingle();
    if (!data) return { error: "This order changed: look at it again." };
    await announce(data as unknown as OrderRow, o.status === "ready" ? "courier_update" : "courier_booked");
    return {};
  });
}

/**
 * Ready to collect; a delivery: out for delivery, arriving in about `arriveInMinutes` (or not said),
 * with whoever is delivering it (if said here).
 */
export const markReady = (orderId: string, businessAgentId: string, arriveInMinutes = 0, courierInput?: { own?: boolean; name?: string; tracking_url?: string }) => byBusiness(orderId, businessAgentId, async (o) => {
  if (arriveInMinutes && (o.fulfilment.type !== "delivery" || !(ARRIVE_CHOICES as readonly number[]).includes(arriveInMinutes))) return { error: "Choose when it'll arrive." };
  let courier: Courier | undefined;
  if (courierInput) {
    if (o.fulfilment.type !== "delivery") return { error: "Only a delivery has a courier." };
    const checked = courierFrom(courierInput);
    if ("error" in checked) return checked;
    courier = checked.courier;
  }
  const eta = arriveInMinutes ? { eta: new Date(Date.now() + arriveInMinutes * 60_000).toISOString(), eta_minutes: arriveInMinutes } : {};
  const changed = arriveInMinutes || courier;
  const done = await move(o.id, ["accepted"], "ready", { ready_at: new Date().toISOString(), ...(changed ? { fulfilment: asJson({ ...o.fulfilment, ...eta, ...(courier ? { courier } : {}) }) } : {}) });
  if (!done) return { error: "Accept the order first." };
  await announce(done, "ready");
  return {};
});

export const markCollected = (orderId: string, businessAgentId: string) => byBusiness(orderId, businessAgentId, async (o) => {
  const done = await move(o.id, ["accepted", "ready"], "collected", { closed_at: new Date().toISOString() });
  if (!done) return { error: `This order can't be marked ${o.fulfilment.type === "delivery" ? "delivered" : "collected"} now.` };
  await announce(done, "collected");
  await (await import("./jobs")).jobFinished(done);
  return {};
});

async function byBusiness(orderId: string, businessAgentId: string, act: (o: OrderRow) => Promise<{ error?: string }>): Promise<{ error?: string }> {
  const order = await getOrder(orderId);
  if (!order || order.business_agent_id !== businessAgentId) return { error: "Not found." };
  return act(order);
}

// ---------------------------------------------------------------- the customer's side

/** Cancel before the business accepts: an unpaid order just closes; a paid one is refunded in full. */
export async function cancelOrder(orderId: string, buyerUserId: string): Promise<{ error?: string }> {
  const order = await getOrder(orderId);
  if (!order || order.buyer_user_id !== buyerUserId) return { error: "Not found." };
  if (order.status === "awaiting_payment") {
    const closed = await move(order.id, ["awaiting_payment"], "cancelled", { reason: "Cancelled by you.", closed_at: new Date().toISOString() });
    if (closed?.checkout_session_id) await expireCheckout(closed.stripe_account_id, closed.checkout_session_id);
    if (closed) await announce(closed, "cancelled_unpaid");
    return closed ? {} : { error: "This order can't be cancelled now." };
  }
  if (order.status === "paid") {
    const done = await refundAndClose(order, ["paid"], "cancelled", "Cancelled by you.");
    if (!done) return { error: "This order can't be cancelled now." };
    await announce(done, "cancelled_by_customer");
    return {};
  }
  // The later time doesn't work for them: cancelled, refunded in full.
  if (order.status === "time_proposed") {
    const done = await refundAndClose(order, ["time_proposed"], "cancelled", NEW_TIME_DECLINED);
    if (!done) return { error: "This order can't be cancelled now." };
    await announce(done, "new_time_declined");
    return {};
  }
  return { error: "The business has already accepted this order, so it can't be cancelled here. Contact the business." };
}

export const NEW_TIME_DECLINED = "The later time didn't suit you.";
export const NEW_TIME_UNANSWERED = "The later time wasn't confirmed in time.";

/** OK to the business's later time: the order is accepted for it. */
export async function confirmNewTime(orderId: string, buyerUserId: string): Promise<{ error?: string }> {
  const order = await getOrder(orderId);
  if (!order || order.buyer_user_id !== buyerUserId) return { error: "Not found." };
  const p = order.fulfilment.proposed;
  if (order.status !== "time_proposed" || !p) return { error: "There's no new time to confirm." };
  if (order.accept_by && Date.parse(order.accept_by) < Date.now()) return { error: "It's too late to confirm: the order is being refunded." };
  const { proposed: _asked, ...rest } = order.fulfilment;
  void _asked;
  const done = await move(order.id, ["time_proposed"], "accepted", {
    accepted_at: new Date().toISOString(),
    fulfilment: asJson({ ...rest, at: p.at, ...(p.until ? { until: p.until } : {}), later: p.later ?? 0 }),
  });
  if (!done) return { error: "This order can't be confirmed now." };
  await announce(done, "new_time_confirmed");
  await (await import("./jobs")).offerJob(done);
  return {};
}

// ---------------------------------------------------------------- the sweeper

/** Paid orders the business didn't accept in 15 minutes: refunded and closed. */
export async function expireUnaccepted(): Promise<number> {
  const { data } = await adminClient().from("orders").select("*").eq("status", "paid").lt("accept_by", new Date().toISOString()).limit(50);
  let n = 0;
  for (const o of (data ?? []) as unknown as OrderRow[]) {
    const done = await refundAndClose(o, ["paid"], "expired", "The business didn't answer in time.");
    if (!done) continue;
    n++;
    await announce(done, "expired");
  }
  return n;
}

/** A later time the customer didn't answer in 15 minutes: cancelled and refunded (they never agreed to it). */
export async function expireUnconfirmedTimes(): Promise<number> {
  const { data } = await adminClient().from("orders").select("*").eq("status", "time_proposed").lt("accept_by", new Date().toISOString()).limit(50);
  let n = 0;
  for (const o of (data ?? []) as unknown as OrderRow[]) {
    const done = await refundAndClose(o, ["time_proposed"], "cancelled", NEW_TIME_UNANSWERED);
    if (!done) continue;
    n++;
    await announce(done, "new_time_expired");
  }
  return n;
}

/**
 * Late orders: the business is reminded (a delivery not out 10 minutes before its window, a pickup not
 * ready at its time), and the customer is told 10 minutes after it was due. Once each, whoever runs it.
 */
export async function warnLateOrders(now = new Date(), /** One business only (tests). */ only?: string): Promise<number> {
  const db = adminClient();
  const soon = new Date(now.getTime() + OUT_BY_MINUTES * 60_000).toISOString();
  let query = db.from("orders").select("*").in("status", ["accepted", "ready"]).lt("fulfilment->>at", soon)
    .or("late_business_at.is.null,late_customer_at.is.null");
  if (only) query = query.eq("business_agent_id", only);
  const { data } = await query.limit(100);
  // Each warning is claimed first: only the run that sets it sends it.
  const claim = async (id: string, column: "late_business_at" | "late_customer_at") =>
    Boolean((await db.from("orders").update(column === "late_business_at" ? { late_business_at: now.toISOString() } : { late_customer_at: now.toISOString() }).eq("id", id).is(column, null).select("id").maybeSingle()).data);
  let n = 0;
  for (const o of (data ?? []) as unknown as OrderRow[]) {
    const late = lateness(o, now);
    if (late.business && !o.late_business_at && (await claim(o.id, "late_business_at"))) { await announce(o, "late_business"); n++; }
    if (late.customer && !o.late_customer_at && (await claim(o.id, "late_customer_at"))) { await announce(o, "late_customer"); n++; }
  }
  return n;
}

/** How long before the deadline the business is reminded to accept. */
export const REMIND_BEFORE_MS = 5 * 60_000;

/** Paid orders with 5 minutes left to accept: the business is reminded (a pinned notification and an alert), once. */
export async function remindUnaccepted(now = new Date(), /** One business only (tests). */ only?: string): Promise<number> {
  const db = adminClient();
  let query = db.from("orders").select("*").eq("status", "paid").is("reminded_at", null)
    .gt("accept_by", now.toISOString()).lte("accept_by", new Date(now.getTime() + REMIND_BEFORE_MS).toISOString());
  if (only) query = query.eq("business_agent_id", only);
  const { data } = await query.limit(50);
  let n = 0;
  for (const o of (data ?? []) as unknown as OrderRow[]) {
    const { data: claimed } = await db.from("orders").update({ reminded_at: now.toISOString() }).eq("id", o.id).is("reminded_at", null).select("id").maybeSingle();
    if (!claimed) continue;
    await announce(o, "accept_reminder");
    n++;
  }
  return n;
}

/** Closed, paid orders whose refund didn't go through yet: try again. */
export async function retryRefunds(): Promise<number> {
  const { data } = await adminClient().from("orders").select("*").in("status", ["declined", "cancelled", "expired"]).not("payment_intent_id", "is", null).is("refunded_at", null).limit(50);
  let n = 0;
  for (const o of (data ?? []) as unknown as OrderRow[]) if (await refundOrder(o)) n++;
  return n;
}

/** The 90-day rule: a delivery's address and phone number are removed from the order and its approval. */
export const KEEP_DELIVERY_DETAILS_MS = 90 * 86_400_000;
export async function removeOldDeliveryDetails(now = Date.now()): Promise<number> {
  const db = adminClient();
  const { data } = await db.from("orders").select("id, mandate_id, shared").eq("fulfilment->>type", "delivery").is("personal_removed_at", null).lt("created_at", new Date(now - KEEP_DELIVERY_DETAILS_MS).toISOString()).limit(200);
  let n = 0;
  for (const o of data ?? []) {
    const { name, offers } = (o.shared ?? {}) as OrderShared;
    const kept = { ...(name ? { name } : {}), ...(offers ? { offers } : {}) };
    const { data: done } = await db.from("orders").update({ shared: kept, personal_removed_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() }).eq("id", o.id).is("personal_removed_at", null).select("id").maybeSingle();
    if (!done) continue;
    // The signed approval held the same details: they go too (it was used long ago).
    const { data: m } = await db.from("mandates").select("contents").eq("id", o.mandate_id).maybeSingle();
    const contents = m?.contents as { shared?: OrderShared } | null;
    if (contents?.shared) await db.from("mandates").update({ contents: asJson({ ...contents, shared: kept }) }).eq("id", o.mandate_id);
    n++;
  }
  return n;
}
