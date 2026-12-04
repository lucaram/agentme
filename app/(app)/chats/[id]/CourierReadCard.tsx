"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { courierReadAction } from "../../orders/actions";

/**
 * Under "I read this as: Deliveroo · picked up · arriving around 19:42…": the business confirms before
 * anything reaches the customer, or says it's not right (then sets it on the order card itself).
 */
export function CourierReadCard({ messageId, status }: { messageId: string; status: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [done, setDone] = useState(status);
  const [error, setError] = useState<string | null>(null);
  const answer = (choice: "apply" | "dismiss") => start(async () => {
    setError(null);
    const r = await courierReadAction(messageId, choice);
    if (r.error) return setError(r.error);
    setDone(choice === "apply" ? "applied" : "dismissed");
    router.refresh();
  });
  return (
    <div className="mt-1 text-xs" data-testid="courier-read">
      {done === "applied" ? <p className="text-muted">✓ Done: the customer was told.</p>
        : done === "dismissed" ? <p className="text-muted">Set aside. You can set the courier on the order card.</p>
        : (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" disabled={pending} onClick={() => answer("apply")} data-testid="courier-read-apply">Yes, tell the customer</button>
            <button type="button" className="btn-ghost" disabled={pending} onClick={() => answer("dismiss")} data-testid="courier-read-dismiss">Not right</button>
          </div>
        )}
      {error && <p className="mt-1 text-danger" role="alert">{error}</p>}
    </div>
  );
}
