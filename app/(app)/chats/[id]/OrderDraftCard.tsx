"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startAuthentication } from "@simplewebauthn/browser";
import type { OrderDraft } from "@/lib/ordering/agent-order";
import { cancelDraftAction, placeOrderAction, prepareOrderAction } from "../order-actions";
import { OrderLive } from "./OrderLive";

const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);

/**
 * An order your agent prepared: what's in it, pickup or delivery (to which of your addresses), exactly
 * what the business will learn, an unticked "send me offers", and "Approve & pay" (your passkey, then
 * Stripe). Nothing is sent before that.
 */
export function OrderDraftCard({ messageId, draft }: { messageId: string; draft: OrderDraft }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [addressId, setAddressId] = useState(draft.address_id ?? "");
  const [offers, setOffers] = useState(false);
  const delivery = draft.way === "delivery";
  const address = draft.addresses?.find((a) => a.id === addressId);

  const approve = () =>
    start(async () => {
      setError(null);
      setStep("Checking your order…");
      const prepared = await prepareOrderAction(messageId, { addressId: delivery ? addressId : undefined, offers });
      if ("error" in prepared) return setError(prepared.error), setStep(null);
      setStep("Confirm with your passkey…");
      let response;
      try {
        response = await startAuthentication({ optionsJSON: prepared.options });
      } catch (e) {
        setStep(null);
        return setError(e instanceof Error && /NotAllowed|AbortError|cancel/i.test(`${e.name} ${e.message}`) ? "Cancelled on your device. Nothing was ordered." : "Your device couldn't confirm it. Nothing was ordered.");
      }
      setStep("Placing your order…");
      const placed = await placeOrderAction(messageId, prepared.mandateId, response);
      if ("error" in placed) return setError(placed.error), setStep(null);
      setStep("Opening the payment page…");
      window.location.assign(placed.paymentUrl);
    });

  return (
    <div className="mt-2 max-w-md space-y-3 rounded-2xl border border-border bg-surface p-3 text-sm" data-testid="order-draft">
      <div className="flex items-center gap-2">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent-soft" aria-hidden>{delivery ? "🛵" : "🛒"}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{draft.business.name}</span>
          <span className="block text-xs text-muted" data-testid="order-business">@{draft.business.handle}{draft.business.area ? ` · ${draft.business.area}` : ""}</span>
          <span className="block text-xs text-muted">{delivery ? "Delivery" : "Pickup"} {draft.at_label}</span>
        </span>
      </div>
      <ul className="divide-y divide-border">
        {draft.lines.map((l) => (
          <li key={l.variant_id} className="flex justify-between gap-3 py-1.5"><span>{l.title}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</span><span>{money(l.unit_amount * l.quantity, draft.currency)}</span></li>
        ))}
        {delivery && draft.delivery_fee > 0 && <li className="flex justify-between gap-3 py-1.5"><span>Delivery</span><span>{money(draft.delivery_fee, draft.currency)}</span></li>}
        <li className="flex justify-between gap-3 py-1.5 font-semibold"><span>Total</span><span>{money(draft.total, draft.currency)}</span></li>
      </ul>
      {draft.status === "draft" ? (
        <>
          {delivery && draft.addresses && (
            <label className="block text-xs">
              <span className="label">Deliver to</span>
              <select className="input text-sm" value={addressId} onChange={(e) => setAddressId(e.target.value)} disabled={pending} data-testid="order-address">
                {draft.addresses.map((a) => <option key={a.id} value={a.id} disabled={!a.in_area}>{a.label} · {a.line}{a.in_area ? "" : " (outside their area)"}</option>)}
              </select>
              <Link href="/settings/orders#addresses" className="mt-1 inline-block text-accent underline">Your addresses</Link>
            </label>
          )}
          <p className="text-xs text-muted" data-testid="order-sharing">
            {delivery
              ? <>@{draft.business.handle} will receive your order, your name ({draft.share_name}), this address{address ? ` (${address.label})` : ""} and its phone number (shared with whoever delivers it, if they use a courier), for this order only. They&apos;re removed after 90 days.</>
              : <>@{draft.business.handle} will receive your order and your name ({draft.share_name}) to hand it over.</>}
            {" "}You pay now; if you cancel before they accept, or they decline, you&apos;re refunded in full.{delivery ? "" : " If you don't collect it, they keep the payment."}
          </p>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" className="mt-0.5" checked={offers} onChange={(e) => setOffers(e.target.checked)} disabled={pending} data-testid="order-offers" />
            <span>Let @{draft.business.handle} send me offers (you can stop any time in Settings → Orders & payments)</span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-primary" disabled={pending || (delivery && !address?.in_area)} onClick={approve} data-testid="approve-order">{pending ? step ?? "Working…" : "Approve & pay"}</button>
            <button type="button" className="btn-ghost" disabled={pending} onClick={() => start(async () => { const r = await cancelDraftAction(messageId); if (r.error) setError(r.error); else router.refresh(); })}>Cancel</button>
          </div>
        </>
      ) : draft.status === "placed" && draft.order_id ? (
        <OrderLive orderId={draft.order_id} business={`@${draft.business.handle}`} paymentUrl={draft.payment_url} />
      ) : (
        <p className="text-xs text-muted">Cancelled. Nothing was ordered.</p>
      )}
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}{/passkey/i.test(error) && <> <Link href="/settings/orders#passkeys" className="underline">Set up a passkey</Link></>}
          {/phone number/i.test(error) && <> <Link href="/settings/privacy" className="underline">Verify your phone</Link></>}
        </p>
      )}
    </div>
  );
}
