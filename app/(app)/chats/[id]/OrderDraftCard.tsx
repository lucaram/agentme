"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startAuthentication } from "@simplewebauthn/browser";
import type { OrderDraft } from "@/lib/ordering/agent-order";
import { cancelDraftAction, placeOrderAction, prepareOrderAction } from "../order-actions";

const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);

/**
 * An order your agent prepared: what's in it, when to pick it up, what the business will learn, and
 * "Approve & pay" (your passkey, then Stripe). Nothing is sent before that.
 */
export function OrderDraftCard({ messageId, draft }: { messageId: string; draft: OrderDraft }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);

  const approve = () =>
    start(async () => {
      setError(null);
      setStep("Checking your order…");
      const prepared = await prepareOrderAction(messageId);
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
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent-soft" aria-hidden>🛒</span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{draft.business.name}</span>
          <span className="block text-xs text-muted">Pickup {draft.pickup_label}</span>
        </span>
      </div>
      <ul className="divide-y divide-border">
        {draft.lines.map((l) => (
          <li key={l.variant_id} className="flex justify-between gap-3 py-1.5"><span>{l.title}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</span><span>{money(l.unit_amount * l.quantity, draft.currency)}</span></li>
        ))}
        <li className="flex justify-between gap-3 py-1.5 font-semibold"><span>Total</span><span>{money(draft.total, draft.currency)}</span></li>
      </ul>
      {draft.status === "draft" ? (
        <>
          <p className="text-xs text-muted">@{draft.business.handle} will receive your order and your name ({draft.share_name}) to hand it over. You pay now; if you cancel before they accept, or they decline, you&apos;re refunded in full. If you don&apos;t collect it, they keep the payment.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-primary" disabled={pending} onClick={approve} data-testid="approve-order">{pending ? step ?? "Working…" : "Approve & pay"}</button>
            <button type="button" className="btn-ghost" disabled={pending} onClick={() => start(async () => { const r = await cancelDraftAction(messageId); if (r.error) setError(r.error); else router.refresh(); })}>Cancel</button>
          </div>
        </>
      ) : draft.status === "placed" && draft.order_id ? (
        <p className="text-xs"><Link href={`/orders/${draft.order_id}`} className="text-accent underline" data-testid="view-order">View your order</Link></p>
      ) : (
        <p className="text-xs text-muted">Cancelled. Nothing was ordered.</p>
      )}
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}{/passkey/i.test(error) && <> <Link href="/settings/passkeys" className="underline">Set up a passkey</Link></>}
        </p>
      )}
    </div>
  );
}
