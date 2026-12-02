"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import { orderCardAction, type OrderCard } from "../order-actions";
import { businessOrderAction, cancelOrderAction } from "../../orders/actions";
import { PauseOrders } from "@/components/business/PauseOrders";

const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);
const MOVING = ["awaiting_payment", "paid", "accepted", "ready"];

function statusLine(o: OrderCard, business: string): [string, string] {
  const delivery = o.way === "delivery";
  const refunded = o.refunded ? " · refunded" : o.paid ? " · refund on its way" : "";
  if (o.side === "business") {
    switch (o.status) {
      case "paid": return ["⏳", "New order · accept it"];
      case "accepted": return ["👍", delivery ? "Accepted · prepare it for delivery" : "Accepted · prepare it"];
      case "ready": return delivery ? ["🛵", "Out for delivery"] : ["✅", "Ready · waiting to be collected"];
      case "collected": return delivery ? ["🏠", "Delivered"] : ["🛍️", "Collected"];
      case "declined": return ["↩️", `You declined it${refunded}`];
      case "expired": return ["↩️", `Not accepted in time${refunded}`];
      default: return ["✖️", `Cancelled by the customer${refunded}`];
    }
  }
  switch (o.status) {
    case "awaiting_payment": return ["💳", "Waiting for payment"];
    case "paid": return ["⏳", `Paid · waiting for ${business} to accept`];
    case "accepted": return ["👍", "Accepted · being prepared"];
    case "ready": return delivery ? ["🛵", "On its way"] : ["✅", "Ready to collect"];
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
export function OrderLive({ orderId, business, paymentUrl, showItems = false }: { orderId: string; business: string; paymentUrl?: string; showItems?: boolean }) {
  const [order, setOrder] = useState<OrderCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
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
      const r = await fn();
      if (r.error) setError(r.error);
      else { setDeclining(false); await load(); }
    });

  if (!order) return error ? <p className="mt-2 text-xs text-danger" role="alert">{error}</p> : <p className="mt-2 text-xs text-muted">Loading the order…</p>;
  const [icon, text] = statusLine(order, business);
  const delivery = order.way === "delivery";
  const isBusiness = order.side === "business";
  const minutesLeft = order.accept_by ? Math.max(0, Math.ceil((Date.parse(order.accept_by) - now) / 60_000)) : null;

  return (
    <div className="mt-2 max-w-md space-y-3 rounded-2xl border border-border bg-surface p-3 text-sm" data-testid={isBusiness ? "business-order" : "order-live"}>
      <p className="flex items-center gap-2 font-medium" data-testid="order-live-status"><span aria-hidden>{icon}</span>{text}</p>
      {confirming && order.status === "awaiting_payment" && <p className="text-xs text-muted" role="status">Payment received by Stripe: confirming it…</p>}
      {isBusiness && (
        <>
          <p className="text-xs text-muted">{order.name ?? "Customer"} · {delivery ? "delivery" : "pickup"}{order.at_label ? ` ${order.at_label}` : ""}</p>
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
          {order.status === "paid" && !declining && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary" disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "accept"))}>Accept</button>
              <button type="button" className="btn-ghost" disabled={pending} onClick={() => setDeclining(true)}>Decline</button>
            </div>
          )}
          {order.status === "paid" && declining && (
            <div className="space-y-2">
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Why? e.g. Sold out of mozzarella (optional)" aria-label="Reason for declining" />
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary" disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "decline", reason))}>Decline and refund</button>
                <button type="button" className="btn-ghost" disabled={pending} onClick={() => setDeclining(false)}>Back</button>
              </div>
            </div>
          )}
          {(order.status === "accepted" || order.status === "ready") && (
            <div className="flex flex-wrap gap-2">
              {order.status === "accepted" && <button type="button" className="btn-primary" disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "ready"))}>{delivery ? "Out for delivery" : "Ready to collect"}</button>}
              <button type="button" className={order.status === "ready" ? "btn-primary" : "btn-ghost"} disabled={pending} onClick={() => act(() => businessOrderAction(orderId, "collected"))}>{delivery ? "Delivered" : "Collected"}</button>
            </div>
          )}
        </>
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
      {isBusiness && MOVING.includes(order.status) && <PauseOrders pausedUntil={order.paused_until} compact onChange={() => void load()} />}
      <p className="text-xs"><Link href={`/orders/${orderId}`} className="text-muted underline" data-testid="order-receipt">Receipt</Link></p>
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
    </div>
  );
}
