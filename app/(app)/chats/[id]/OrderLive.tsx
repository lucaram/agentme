"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import { orderCardAction, type OrderCard } from "../order-actions";
import { businessOrderAction, cancelOrderAction, confirmNewTimeAction } from "../../orders/actions";
import { PauseOrders } from "@/components/business/PauseOrders";

const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);
/** "Arrives in about…" (see ARRIVE_CHOICES). */
const ARRIVE = [10, 20, 30, 45, 60];
const MOVING = ["awaiting_payment", "paid", "time_proposed", "accepted", "ready"];

function statusLine(o: OrderCard, business: string): [string, string] {
  const delivery = o.way === "delivery";
  const refunded = o.refunded ? " · refunded" : o.paid ? " · refund on its way" : "";
  if (o.side === "business") {
    switch (o.status) {
      case "paid": return ["⏳", "New order · accept it"];
      case "time_proposed": return ["⏳", `Waiting for the customer to OK ${o.proposed?.label ?? "the new time"}`];
      case "accepted": return ["👍", delivery ? `Accepted · deliver ${o.times_label ?? ""}`.trim() : `Accepted · have it ready by ${o.times_label ?? ""}`.trim()];
      case "ready": return delivery ? ["🛵", `Out for delivery${o.eta_label ? ` · arriving around ${o.eta_label}` : ""}`] : ["✅", "Ready · waiting to be collected"];
      case "collected": return delivery ? ["🏠", "Delivered"] : ["🛍️", "Collected"];
      case "declined": return ["↩️", `You declined it${refunded}`];
      case "expired": return ["↩️", `Not accepted in time${refunded}`];
      default: return ["✖️", `Cancelled by the customer${refunded}`];
    }
  }
  switch (o.status) {
    case "awaiting_payment": return ["💳", "Waiting for payment"];
    case "paid": return ["⏳", `Paid · waiting for ${business} to accept`];
    case "time_proposed": return ["⏰", `${business || "The business"} can do ${o.proposed?.label ?? "a later time"}: is that OK?`];
    case "accepted": return ["👍", o.times_label ? `Accepted · ${delivery ? "arriving" : "ready by"} ${o.times_label}` : "Accepted · being prepared"];
    case "ready": return delivery ? ["🛵", o.eta_label ? `On its way · arriving around ${o.eta_label}` : "On its way"] : ["✅", "Ready to collect"];
    case "collected": return delivery ? ["🏠", "Delivered"] : ["🛍️", "Collected"];
    case "declined": return ["↩️", `Declined${refunded}`];
    case "expired": return ["↩️", `Not accepted in time${refunded}`];
    default: return ["✖️", `Cancelled${refunded}`];
  }
}

/**
 * An order, live, in My Agent: where it stands and what you can do now. For the customer (under their
 * order card): finish paying, or cancel before it's accepted. For the business (its own topic for the
 * order): the order, who to hand it to or where to deliver it, and Accept / Decline / Ready / Collected.
 */
export function OrderLive({ orderId, business, paymentUrl, showItems = false, onlyWhile }: { orderId: string; business: string; paymentUrl?: string; showItems?: boolean; /** Shown only while the order is in this state (the "new time?" question, under its message). */ onlyWhile?: string }) {
  const [order, setOrder] = useState<OrderCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [moreTime, setMoreTime] = useState<number | null>(null);
  // Acted on here: stays in view (with where the order stands now), even once it's past `onlyWhile`.
  const [touched, setTouched] = useState(false);
  // A delivery going out: "arrives in about…" choices.
  const [sending, setSending] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    const r = await orderCardAction(orderId);
    if ("error" in r) setError(r.error);
    else { setOrder(r); setNow(Date.now()); }
  }, [orderId]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the card loads its order once, then follows it
  useEffect(() => { void load(); }, [load]);
  // Back from Stripe's page: "confirming" until Stripe tells us it's paid.
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the address once, on arrival
      setConfirming(new URLSearchParams(window.location.search).get("paid") === orderId);
    } catch { /* no address */ }
  }, [orderId]);
  // While it's still moving, check every few seconds (only while the page is in view).
  const moving = !order || MOVING.includes(order.status);
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 8000);
    return () => clearInterval(timer);
  }, [moving, load]);

  const act = (fn: () => Promise<{ error?: string }>) =>
    start(async () => {
      setError(null);
      setTouched(true);
      const r = await fn();
      if (r.error) setError(r.error);
      else { setDeclining(false); setMoreTime(null); setSending(false); await load(); }
    });

  if (!order) return onlyWhile ? null : error ? <p className="mt-2 text-xs text-danger" role="alert">{error}</p> : <p className="mt-2 text-xs text-muted">Loading the order…</p>;
  if (onlyWhile && order.status !== onlyWhile && !touched) return null;
  const [icon, text] = statusLine(order, business || order.business);
  const delivery = order.way === "delivery";
  const isBusiness = order.side === "business";
  const minutesLeft = order.accept_by ? Math.max(0, Math.ceil((Date.parse(order.accept_by) - now) / 60_000)) : null;

  return (
    <div className="mt-2 max-w-md space-y-3 rounded-2xl border border-border bg-surface p-3 text-sm" data-testid={isBusiness ? "business-order" : "order-live"}>
      <p className="flex items-center gap-2 font-medium" data-testid="order-live-status"><span aria-hidden>{icon}</span>{text}</p>
      {confirming && order.status === "awaiting_payment" && <p className="text-xs text-muted" role="status">Payment received by Stripe: confirming it…</p>}
      {isBusiness && (
        <>
          <p className="text-xs text-muted" data-testid="order-when">{order.name ?? "Customer"} · {delivery ? "delivery" : "pickup"}{order.at_label ? ` ${order.at_label}` : ""}{order.later ? ` · ${order.later} min later than planned` : ""}</p>
          {showItems && (
            <ul className="divide-y divide-border">
              {order.lines.map((l, i) => <li key={i} className="flex justify-between gap-3 py-1.5"><span>{l.title}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</span><span>{money(l.amount, order.currency)}</span></li>)}
              <li className="flex justify-between gap-3 py-1.5 font-semibold"><span>Total</span><span>{money(order.total, order.currency)}</span></li>
            </ul>
          )}
          {order.delivery && (
            <div className="space-y-0.5 rounded-xl border border-border p-2" data-testid="order-delivery">
              <p className="font-medium">🛵 Delivery{order.delivery.district ? ` · ${order.delivery.district}` : ""}</p>
              {order.delivery.address ? (
                <>
                  <p>{order.name ? `${order.name}, ` : ""}{order.delivery.address}</p>
                  {order.delivery.phone && <p>📞 <a href={`tel:${order.delivery.phone.replace(/[^\d+]/g, "")}`} className="underline">{order.delivery.phone}</a></p>}
                  {order.delivery.instructions && <p className="text-muted">“{order.delivery.instructions}”</p>}
                  <p className="text-xs text-muted">For this order only: removed 90 days after it was placed.</p>
                </>
              ) : <p className="text-muted">The address and phone number were removed 90 days after the order.</p>}
            </div>
          )}
          {order.offers && <p className="text-xs" data-testid="order-offers-consent">✓ {order.name ?? "The customer"} is happy to hear about your offers.</p>}
          {order.status === "paid" && minutesLeft !== null && <p className="text-xs">Accept within <b>{minutesLeft} {minutesLeft === 1 ? "minute" : "minutes"}</b>, or the customer is refunded automatically.</p>}
          {order.status === "paid" && !declining && moreTime === null && (
            <>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary" disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "accept"))} data-testid="accept-order">Accept{order.times_label ? ` · ${order.times_label}` : ""}</button>
                <button type="button" className="btn-ghost" disabled={pending} onClick={() => setDeclining(true)}>Decline</button>
              </div>
              {order.later_options.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="more-time">
                  <span className="text-muted">Need more time?</span>
                  {order.later_options.map((o) => <button key={o.minutes} type="button" className="rounded-full border border-border px-2 py-0.5 hover:bg-accent-soft" disabled={pending} onClick={() => setMoreTime(o.minutes)}>+{o.minutes} min</button>)}
                </div>
              )}
            </>
          )}
          {order.status === "paid" && moreTime !== null && (() => {
            const o = order.later_options.find((x) => x.minutes === moreTime);
            if (!o) return null;
            return (
              <div className="space-y-2 rounded-xl border border-border p-2" data-testid="more-time-confirm">
                <p className="text-xs">{o.ask
                  ? <>Ask {order.name ?? "the customer"} if {o.label} is OK ({o.minutes} minutes later). They have 15 minutes to agree, or they&apos;re refunded in full.</>
                  : <>Accept for {o.label} ({o.minutes} minutes later). {order.name ?? "The customer"} is told straight away.</>}</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-primary" disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "accept", "", o.minutes))} data-testid="more-time-go">{o.ask ? `Ask for ${o.label}` : `Accept for ${o.label}`}</button>
                  <button type="button" className="btn-ghost" disabled={pending} onClick={() => setMoreTime(null)}>Back</button>
                </div>
              </div>
            );
          })()}
          {order.status === "time_proposed" && minutesLeft !== null && <p className="text-xs">{order.name ?? "The customer"} has <b>{minutesLeft} {minutesLeft === 1 ? "minute" : "minutes"}</b> to OK {order.proposed?.label}, or they&apos;re refunded automatically.</p>}
          {order.status === "paid" && declining && (
            <div className="space-y-2">
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Why? e.g. Sold out of mozzarella (optional)" aria-label="Reason for declining" />
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary" disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "decline", reason))}>Decline and refund</button>
                <button type="button" className="btn-ghost" disabled={pending} onClick={() => setDeclining(false)}>Back</button>
              </div>
            </div>
          )}
          {order.status === "accepted" && delivery && sending && (
            <div className="space-y-2 rounded-xl border border-border p-2" data-testid="arrive-in">
              <p className="text-xs">It&apos;s going out now. When will it arrive? {order.name ?? "The customer"} is told.</p>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted">In about</span>
                {ARRIVE.map((m) => <button key={m} type="button" className="rounded-full border border-border px-2 py-0.5 hover:bg-accent-soft" disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "ready", "", m))}>{m} min</button>)}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-ghost" disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "ready"))} data-testid="arrive-unsaid">Out for delivery (don&apos;t say when)</button>
                <button type="button" className="btn-ghost" disabled={pending} onClick={() => setSending(false)}>Back</button>
              </div>
            </div>
          )}
          {(order.status === "accepted" || order.status === "ready") && !sending && (
            <div className="flex flex-wrap gap-2">
              {order.status === "accepted" && <button type="button" className="btn-primary" disabled={pending} onClick={() => (delivery ? setSending(true) : act(() => businessOrderAction(orderId, "ready")))} data-testid="order-ready">{delivery ? "Out for delivery" : "Ready to collect"}</button>}
              <button type="button" className={order.status === "ready" ? "btn-primary" : "btn-ghost"} disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "collected"))}>{delivery ? "Delivered" : "Collected"}</button>
            </div>
          )}
        </>
      )}
      {!isBusiness && order.status === "time_proposed" && (
        <div className="space-y-2" data-testid="new-time">
          <p className="text-xs">{minutesLeft !== null ? <>Answer within <b>{minutesLeft} {minutesLeft === 1 ? "minute" : "minutes"}</b>: if you don&apos;t, the order is cancelled and you&apos;re refunded {money(order.total, order.currency)} in full.</> : null}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" disabled={pending} onClick={() => act(() => confirmNewTimeAction(orderId))} data-testid="ok-new-time">OK, {order.proposed?.label} works</button>
            <button type="button" className="btn-ghost" disabled={pending} onClick={() => act(() => cancelOrderAction(orderId))} data-testid="decline-new-time">Cancel and refund</button>
          </div>
        </div>
      )}
      {!isBusiness && (order.status === "awaiting_payment" || order.status === "paid") && (
        <div className="flex flex-wrap gap-2">
          {order.status === "awaiting_payment" && paymentUrl && <a href={paymentUrl} className="btn-primary" data-testid="finish-paying">Finish paying</a>}
          <button type="button" className="btn-ghost" disabled={pending} data-testid="cancel-order"
            onClick={() => { if (order.status === "awaiting_payment" || window.confirm(`Cancel this order? You'll be refunded ${money(order.total, order.currency)} in full.`)) act(() => cancelOrderAction(orderId)); }}>
            {order.status === "paid" ? "Cancel and refund" : "Cancel order"}
          </button>
        </div>
      )}
      {!isBusiness && order.status === "awaiting_payment" && <p className="text-xs text-muted">Nothing reaches {business} until it&apos;s paid.</p>}
      {isBusiness && MOVING.includes(order.status) && <PauseOrders pausedUntil={order.paused_until} busy={order.busy} compact onChange={() => void load()} />}
      <p className="text-xs"><Link href={`/orders/${orderId}`} className="text-muted underline" data-testid="order-receipt">Receipt</Link></p>
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
    </div>
  );
}
