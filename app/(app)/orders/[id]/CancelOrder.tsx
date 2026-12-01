"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelOrderAction } from "../actions";

/** Cancel before the business accepts (refunded in full if paid). */
export function CancelOrder({ orderId, paid }: { orderId: string; paid: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <button type="button" className="btn-ghost" disabled={pending} data-testid="cancel-order"
        onClick={() => { if (confirm(paid ? "Cancel this order? You'll be refunded in full." : "Cancel this order?")) start(async () => { const r = await cancelOrderAction(orderId); if (r.error) setError(r.error); else router.refresh(); }); }}>
        {pending ? "Cancelling…" : paid ? "Cancel and refund" : "Cancel order"}
      </button>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}
