"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { busyOrdersAction, pauseOrdersAction } from "@/app/(app)/orders/actions";

const time = (iso: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/**
 * Busy? New orders take 15 or 30 minutes longer for the next hour (customers see the later time before
 * they pay), or pause new orders for 30 minutes, an hour or until tomorrow (orders already placed carry
 * on; customers' agents say when you're back). Or back to normal now.
 */
export function PauseOrders({ pausedUntil, busy: busyAtFirst = null, compact = false, onChange }: { pausedUntil: string | null; busy?: { extra: number; until: string } | null; compact?: boolean; onChange?: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [until, setUntil] = useState(pausedUntil);
  const [busy, setBusy] = useState(busyAtFirst);
  const slower = (choice: "15" | "30" | "off") => start(async () => {
    setError(null);
    const r = await busyOrdersAction(choice);
    if (r.error) return setError(r.error);
    setBusy(r.busy ?? null);
    onChange?.();
    router.refresh();
  });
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
        <>
        {busy ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="busy-on">
            <span className="font-medium">⏱ Busy: new orders take {busy.extra} min longer until {time(busy.until).split(" ").pop()}</span>
            <button type="button" className={link} disabled={pending} onClick={() => slower("off")}>Back to normal</button>
          </p>
        ) : (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="busy-off">
            <span className={compact ? "text-muted" : "font-medium"}>Busy? New orders take longer for an hour:</span>
            <button type="button" className={link} disabled={pending} onClick={() => slower("15")}>+15 min</button>
            <button type="button" className={link} disabled={pending} onClick={() => slower("30")}>+30 min</button>
          </p>
        )}
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={compact ? "text-muted" : "font-medium"}>{busy ? "Too busy?" : "Or"} pause new orders:</span>
          <button type="button" className={link} disabled={pending} onClick={() => pause("30")}>30 min</button>
          <button type="button" className={link} disabled={pending} onClick={() => pause("60")}>1 hour</button>
          <button type="button" className={link} disabled={pending} onClick={() => pause("tomorrow")}>until tomorrow</button>
        </p>
        </>
      )}
      {!compact && <p className="mt-1 text-muted">Orders already placed carry on. Customers see the later time before they pay, and their agents say when you&apos;re back from a pause.</p>}
      {error && <p className="mt-1 text-danger" role="alert">{error}</p>}
    </div>
  );
}
