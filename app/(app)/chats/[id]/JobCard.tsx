"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { jobAction, jobCardAction } from "../../orders/actions";
import type { JobCard as Job } from "@/lib/orders/jobs";
import { DeviceAlerts } from "@/components/alerts/DeviceAlerts";

const ARRIVE = [10, 20, 30, 45, 60];

/**
 * A delivery job from a business, in the courier's My Agent: pickup, area and time; accept or decline
 * within 10 minutes. Once accepted: where to deliver it and who to call, then "Picked up" (arriving in
 * about…) and "Delivered". Each step updates the customer.
 */
export function JobCard({ orderId }: { orderId: string }) {
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [now, setNow] = useState(() => Date.now());
  const load = useCallback(async () => {
    const r = await jobCardAction(orderId);
    if ("error" in r) setError(r.error); else { setJob(r); setNow(Date.now()); }
  }, [orderId]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the card loads its job once, then follows it
  useEffect(() => { void load(); }, [load]);
  const open = !job || (job.status === "offered" || job.status === "accepted") && job.order_status !== "collected";
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 8000);
    return () => clearInterval(timer);
  }, [open, load]);
  const act = (step: "accept" | "decline" | "picked_up" | "delivered", minutes = 0) => start(async () => {
    setError(null);
    const r = await jobAction(orderId, step, minutes);
    if (r.error) setError(r.error);
    await load();
  });

  if (!job) return error ? <p className="mt-2 text-xs text-danger" role="alert">{error}</p> : <p className="mt-2 text-xs text-muted">Loading the job…</p>;
  const left = Math.max(0, Math.ceil((Date.parse(job.answer_by) - now) / 60_000));
  const status =
    job.status === "declined" ? "You declined this job"
    : job.status === "missed" ? "Not answered in time: the business was told"
    : job.status === "offered" ? `New job · accept within ${left} ${left === 1 ? "minute" : "minutes"}`
    : job.order_status === "collected" ? "Delivered ✓"
    : job.order_status === "ready" ? `On its way${job.eta ? ` · arriving around ${job.eta}` : ""}`
    : "Accepted · pick it up";
  return (
    <div className="mt-2 max-w-md space-y-3 rounded-2xl border border-border bg-surface p-3 text-sm" data-testid="job-card">
      <p className="font-medium" data-testid="job-status-line">🛵 {status}</p>
      <div className="space-y-1 text-xs">
        <p><b>Pick up:</b> {job.business.name} (@{job.business.handle}){job.business.address ? ` · ${job.business.address}` : ""}</p>
        <p><b>Deliver:</b> {job.district ?? "the customer"}{job.due ? ` · ${job.due}` : ""} · {job.items} {job.items === 1 ? "item" : "items"}</p>
        {job.dropoff && (
          <div className="rounded-xl border border-border p-2" data-testid="job-dropoff">
            {job.dropoff.address ? (
              <>
                <p>{job.dropoff.name ? `${job.dropoff.name}, ` : ""}{job.dropoff.address}</p>
                {job.dropoff.phone && <p>📞 <a href={`tel:${job.dropoff.phone.replace(/[^\d+]/g, "")}`} className="underline">{job.dropoff.phone}</a></p>}
                {job.dropoff.instructions && <p className="text-muted">“{job.dropoff.instructions}”</p>}
                <p className="text-muted">For this delivery only: removed 90 days after the order.</p>
              </>
            ) : <p className="text-muted">The address and phone number were removed 90 days after the order.</p>}
          </div>
        )}
        {job.status === "offered" && <p className="text-muted">You&apos;ll see the customer&apos;s address and phone number once you accept.</p>}
      </div>
      {job.status === "offered" && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={pending} onClick={() => act("accept")} data-testid="job-accept">Accept the job</button>
          <button type="button" className="btn-ghost" disabled={pending} onClick={() => act("decline")} data-testid="job-decline">Can&apos;t take it</button>
        </div>
      )}
      {job.status === "accepted" && job.order_status === "accepted" && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="job-picked-up">
          <span className="text-muted">Picked up? Arrives in about</span>
          {ARRIVE.map((m) => <button key={m} type="button" className="rounded-full border border-border px-2 py-0.5 hover:bg-accent-soft" disabled={pending} onClick={() => act("picked_up", m)}>{m} min</button>)}
        </div>
      )}
      {job.status === "accepted" && job.order_status === "ready" && (
        <button type="button" className="btn-primary" disabled={pending} onClick={() => act("delivered")} data-testid="job-delivered">Delivered</button>
      )}
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
      {job.status === "offered" && <DeviceAlerts />}
    </div>
  );
}
