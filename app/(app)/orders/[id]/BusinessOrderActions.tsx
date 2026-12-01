"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { businessOrderAction } from "../actions";

/** The business's buttons for one order: Accept or Decline (refunded), then Ready (Out for delivery), then Collected (Delivered). */
export function BusinessOrderActions({ orderId, status, delivery = false }: { orderId: string; status: string; delivery?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const act = (step: "accept" | "decline" | "ready" | "collected") =>
    start(async () => {
      setError(null);
      const r = await businessOrderAction(orderId, step, reason);
      if (r.error) setError(r.error);
      else { setDeclining(false); router.refresh(); }
    });
  return (
    <div className="card space-y-2" data-testid="business-order-actions">
      {status === "paid" && !declining && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={pending} onClick={() => act("accept")}>Accept</button>
          <button type="button" className="btn-ghost" disabled={pending} onClick={() => setDeclining(true)}>Decline</button>
        </div>
      )}
      {status === "paid" && declining && (
        <div className="space-y-2">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Why? e.g. Sold out of mozzarella (optional)" aria-label="Reason for declining" />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" disabled={pending} onClick={() => act("decline")}>Decline and refund</button>
            <button type="button" className="btn-ghost" disabled={pending} onClick={() => setDeclining(false)}>Back</button>
          </div>
        </div>
      )}
      {status === "accepted" && <button type="button" className="btn-primary" disabled={pending} onClick={() => act("ready")}>{delivery ? "Out for delivery" : "Ready to collect"}</button>}
      {(status === "accepted" || status === "ready") && <button type="button" className="btn-ghost" disabled={pending} onClick={() => act("collected")}>{delivery ? "Delivered" : "Collected"}</button>}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}
