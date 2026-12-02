"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { pauseOrdersAction } from "@/app/(app)/orders/actions";

const time = (iso: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/**
 * Busy? Pause new orders for 30 minutes, an hour or until tomorrow (orders already placed carry on);
 * customers' agents say when you're back. Or take them again now.
 */
export function PauseOrders({ pausedUntil, compact = false, onChange }: { pausedUntil: string | null; compact?: boolean; onChange?: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [until, setUntil] = useState(pausedUntil);
  const [error, setError] = useState<string | null>(null);
  const pause = (choice: "30" | "60" | "tomorrow" | "resume") => start(async () => {
    setError(null);
    const r = await pauseOrdersAction(choice);
    if (r.error) return setError(r.error);
    setUntil(r.until ?? null);
    onChange?.();
    router.refresh();
  });
  const link = "text-accent underline disabled:opacity-40";
  return (
    <div className={`text-xs ${compact ? "" : "rounded-xl border border-border p-3"}`} data-testid="pause-orders">
      {until ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">⏸ New orders paused until {time(until)}</span>
          <button type="button" className={link} disabled={pending} onClick={() => pause("resume")}>Take orders again now</button>
        </p>
      ) : (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={compact ? "text-muted" : "font-medium"}>Busy? Pause new orders:</span>
          <button type="button" className={link} disabled={pending} onClick={() => pause("30")}>30 min</button>
          <button type="button" className={link} disabled={pending} onClick={() => pause("60")}>1 hour</button>
          <button type="button" className={link} disabled={pending} onClick={() => pause("tomorrow")}>until tomorrow</button>
        </p>
      )}
      {!compact && <p className="mt-1 text-muted">Orders already placed carry on. Customers&apos; agents say when you&apos;re back.</p>}
      {error && <p className="mt-1 text-danger" role="alert">{error}</p>}
    </div>
  );
}
