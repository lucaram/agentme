"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { DAYS, parseAreas, type Day, type Hours } from "@/lib/ordering/catalog";
import { connectStripeAction, saveOrderingAction, setOrderableAction } from "./ordering-actions";

export type OrderingItem = { group_id: string; name: string; category: string | null; price: string; orderable: boolean; reason: string | null };
type Settings = {
  enabled: boolean; notice_minutes: number; min_order: number; max_order: number; hours: Hours; contacts_only: boolean; currency: string;
  pickup: boolean; delivery: boolean; delivery_areas: string; delivery_fee: number; delivery_min_order: number; delivery_notice_minutes: number; delivery_hours: Hours;
};

const DAY_NAME: Record<Day, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const NOTICE = [10, 15, 20, 30, 45, 60, 90, 120];
const noticeLabel = (m: number) => (m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`);

/** Opening windows for each day of the week (up to two a day); a day with none is closed. */
function HoursEditor({ hours, onChange, testId }: { hours: Hours; onChange: (hours: Hours) => void; testId: string }) {
  const setDay = (day: Day, windows: [string, string][]) => onChange({ ...hours, [day]: windows });
  return (
    <ul className="space-y-1.5">
      {DAYS.map((day) => {
        const windows = hours[day] ?? [];
        return (
          <li key={day} className="flex flex-wrap items-center gap-2 text-sm" data-testid={testId}>
            <span className="w-24 shrink-0">{DAY_NAME[day]}</span>
            {!windows.length ? (
              <button type="button" className="text-xs text-accent hover:underline" onClick={() => setDay(day, [["12:00", "21:00"]])}>Closed · add hours</button>
            ) : (
              <>
                {windows.map(([from, to], n) => (
                  <span key={n} className="flex items-center gap-1">
                    <input type="time" className="input w-auto py-1 text-sm" aria-label={`${DAY_NAME[day]} from`} value={from} onChange={(e) => setDay(day, windows.map((w, k) => (k === n ? [e.target.value, w[1]] : w)))} />
                    –
                    <input type="time" className="input w-auto py-1 text-sm" aria-label={`${DAY_NAME[day]} to`} value={to} onChange={(e) => setDay(day, windows.map((w, k) => (k === n ? [w[0], e.target.value] : w)))} />
                  </span>
                ))}
                {windows.length < 2 && <button type="button" className="text-xs text-accent hover:underline" onClick={() => setDay(day, [...windows, ["18:00", "22:00"]])}>+ time</button>}
                <button type="button" className="text-xs text-muted hover:underline" onClick={() => setDay(day, [])}>Closed</button>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** "Orders": what customers' agents can order, when it can be picked up, and the limits. */
export type Payments = { configured: boolean; connected: boolean; ready: boolean };

export function OrderingEditor({ settings, items, payments }: { settings: Settings; items: OrderingItem[]; payments: Payments }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [form, setForm] = useState(settings);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState("");
  const symbol = settings.currency === "GBP" ? "£" : settings.currency === "EUR" ? "€" : settings.currency === "USD" ? "$" : `${settings.currency} `;

  const run = (fn: () => Promise<{ error?: string; skipped?: number }>, ok: (r: { skipped?: number }) => string, failed?: () => void) =>
    start(async () => {
      const r = await fn();
      setMessage(r.error ? { ok: false, text: r.error } : { ok: true, text: ok(r) });
      if (r.error) failed?.();
      else router.refresh();
    });
  // A refused save ("choose at least one item first") leaves the switch as it was saved.
  const save = (enabled = form.enabled) => {
    const areas = parseAreas(form.delivery_areas);
    if (areas.invalid.length) return setMessage({ ok: false, text: `These aren't postcode districts: ${areas.invalid.slice(0, 5).join(", ")}. Use the first half of a postcode, like SW1A or E1.` });
    run(() => saveOrderingAction({ ...form, enabled, delivery_areas: areas.areas }), () => (enabled ? "Saved. Your agent takes orders for these items." : "Saved."), () => setForm((f) => ({ ...f, enabled: settings.enabled })));
  };
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((i) => !q || `${i.name} ${i.category ?? ""}`.toLowerCase().includes(q));
  }, [items, query]);
  const byCategory = useMemo(() => {
    const groups = new Map<string, OrderingItem[]>();
    for (const i of shown) groups.set(i.category ?? "Other", [...(groups.get(i.category ?? "Other") ?? []), i]);
    return [...groups];
  }, [shown]);
  const chosen = items.filter((i) => i.orderable).length;
  const canChoose = shown.filter((i) => !i.reason && !i.orderable).map((i) => i.group_id);

  const connectStripe = () =>
    start(async () => {
      setMessage(null);
      const r = await connectStripeAction();
      if (r.error || !r.url) return setMessage({ ok: false, text: r.error ?? "Couldn't reach Stripe just now." });
      window.location.assign(r.url);
    });

  return (
    <div className="space-y-5" data-testid="ordering">
      {/* Payments: every order is paid when it's placed, straight to the business's own Stripe account. */}
      <section className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-3" aria-label="Payments" data-testid="stripe-status">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent-soft" aria-hidden>💳</span>
        <span className="min-w-0 flex-1">
          {!payments.configured ? (
            <span className="block text-sm">Payments aren&apos;t available on this AGENTME yet.</span>
          ) : payments.ready ? (
            <>
              <span className="block text-sm font-medium">✓ Stripe connected</span>
              <span className="block text-xs text-muted">Customers pay when they order, straight to your Stripe account. AGENTME takes no fee.</span>
            </>
          ) : (
            <>
              <span className="block text-sm font-medium">{payments.connected ? "Finish setting up Stripe" : "Connect Stripe to take orders"}</span>
              <span className="block text-xs text-muted">{payments.connected ? "Stripe needs a few more details before you can take payments." : "Every order is paid when it's placed, straight to your own Stripe account. AGENTME takes no fee."}</span>
            </>
          )}
        </span>
        {payments.configured && (payments.ready ? (
          <a href="https://dashboard.stripe.com" target="_blank" rel="noopener noreferrer" className="btn-ghost shrink-0 px-3 py-1 text-xs">Open Stripe</a>
        ) : (
          <button type="button" className="btn-primary shrink-0 px-3 py-1 text-xs" disabled={pending} onClick={connectStripe} data-testid="connect-stripe">{payments.connected ? "Finish setting up" : "Connect Stripe"}</button>
        ))}
      </section>

      <label className="flex items-start gap-3 rounded-xl border border-border p-3">
        <input type="checkbox" className="mt-1" checked={form.enabled} disabled={pending || (!form.enabled && !payments.ready)} data-testid="ordering-enabled"
          onChange={(e) => { const enabled = e.target.checked; setForm((f) => ({ ...f, enabled })); save(enabled); }} />
        <span>
          <span className="block font-medium">Take orders through your agent</span>
          <span className="block text-xs text-muted">{payments.ready ? "Customers' agents can see what you sell and order it for pickup or delivery. Every order is paid when it's placed." : "Connect Stripe first: every order is paid when it's placed."}</span>
        </span>
      </label>

      <section className="space-y-2" aria-label="What customers can order">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">What customers can order</h3>
          <span className="text-xs text-muted">{chosen} of {items.length} chosen</span>
          {items.length > 8 && <input className="input ml-auto w-auto min-w-0 flex-1 py-1 text-sm sm:max-w-56" placeholder="Search" aria-label="Search items" value={query} onChange={(e) => setQuery(e.target.value)} />}
        </div>
        {!items.length ? (
          <p className="text-sm text-muted">Add your products and services in Prices first.</p>
        ) : (
          <>
            <div className="flex gap-3 text-xs">
              <button type="button" className="text-accent hover:underline disabled:opacity-40" disabled={pending || !canChoose.length} onClick={() => run(() => setOrderableAction(canChoose, true), (r) => `Added ${canChoose.length - (r.skipped ?? 0)}.`)}>Choose all{query ? " shown" : ""}</button>
              <button type="button" className="text-muted hover:underline disabled:opacity-40" disabled={pending || !chosen} onClick={() => run(() => setOrderableAction(items.filter((i) => i.orderable).map((i) => i.group_id), false), () => "Cleared.")}>Clear all</button>
            </div>
            <ul className="max-h-96 space-y-3 overflow-y-auto rounded-xl border border-border p-3">
              {byCategory.map(([category, list]) => (
                <li key={category}>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{category}</p>
                  <ul className="space-y-1">
                    {list.map((i) => (
                      <li key={i.group_id}>
                        <label className={`flex items-start gap-2 text-sm ${i.reason ? "text-muted" : ""}`} title={i.reason ?? undefined} data-testid="orderable-item">
                          <input type="checkbox" className="mt-1" checked={i.orderable} disabled={pending || (!!i.reason && !i.orderable)}
                            onChange={(e) => run(() => setOrderableAction([i.group_id], e.target.checked), () => (e.target.checked ? `${i.name} can be ordered.` : `${i.name} can't be ordered now.`))} />
                          <span className="min-w-0 flex-1">{i.name} <span className="text-xs text-muted">· {i.price}</span>{i.reason && <span className="block text-xs">{i.reason}</span>}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="space-y-2 rounded-xl border border-border p-3" aria-label="Pickup">
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" checked={form.pickup} onChange={(e) => setForm((f) => ({ ...f, pickup: e.target.checked }))} data-testid="ordering-pickup" />
          Pickup
        </label>
        {form.pickup && (
          <>
            <HoursEditor hours={form.hours} onChange={(hours) => setForm((f) => ({ ...f, hours }))} testId="pickup-day" />
            <label className="block max-w-56 text-sm">
              <span className="label">Notice needed</span>
              <select className="input" value={form.notice_minutes} onChange={(e) => setForm((f) => ({ ...f, notice_minutes: Number(e.target.value) }))}>
                {NOTICE.map((m) => <option key={m} value={m}>{noticeLabel(m)}</option>)}
              </select>
            </label>
          </>
        )}
      </section>

      <section className="space-y-3 rounded-xl border border-border p-3" aria-label="Delivery" data-testid="ordering-delivery-section">
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={form.delivery} onChange={(e) => setForm((f) => ({ ...f, delivery: e.target.checked }))} data-testid="ordering-delivery" />
          <span>
            <span className="block font-medium">Delivery</span>
            <span className="block text-xs text-muted">Your own staff deliver. For each delivery you get the customer&apos;s name, address and a phone number, for that order only; they&apos;re removed after 90 days.</span>
          </span>
        </label>
        {form.delivery && (
          <>
            <label className="block text-sm">
              <span className="label">Postcode districts you deliver to</span>
              <input className="input" value={form.delivery_areas} onChange={(e) => setForm((f) => ({ ...f, delivery_areas: e.target.value }))} placeholder="SW1A, SW1V, SW3" data-testid="delivery-areas" />
              <span className="hint">The first half of a postcode, separated by commas.</span>
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="text-sm">
                <span className="label">Delivery fee ({symbol.trim()})</span>
                <input type="number" min={0} step="0.5" className="input" value={form.delivery_fee} onChange={(e) => setForm((f) => ({ ...f, delivery_fee: Number(e.target.value) }))} data-testid="delivery-fee" />
              </label>
              <label className="text-sm">
                <span className="label">Minimum for delivery ({symbol.trim()})</span>
                <input type="number" min={0} step="0.5" className="input" value={form.delivery_min_order} onChange={(e) => setForm((f) => ({ ...f, delivery_min_order: Number(e.target.value) }))} />
              </label>
              <label className="text-sm">
                <span className="label">Notice needed</span>
                <select className="input" value={form.delivery_notice_minutes} onChange={(e) => setForm((f) => ({ ...f, delivery_notice_minutes: Number(e.target.value) }))}>
                  {NOTICE.filter((m) => m >= 10).map((m) => <option key={m} value={m}>{noticeLabel(m)}</option>)}
                </select>
              </label>
            </div>
            <p className="text-sm font-medium">Delivery hours</p>
            <HoursEditor hours={form.delivery_hours} onChange={(delivery_hours) => setForm((f) => ({ ...f, delivery_hours }))} testId="delivery-day" />
          </>
        )}
      </section>

      <section className="grid gap-3 sm:grid-cols-2" aria-label="Order limits">
        <label className="text-sm">
          <span className="label">Minimum order ({symbol.trim()})</span>
          <input type="number" min={0} step="0.5" className="input" value={form.min_order} onChange={(e) => setForm((f) => ({ ...f, min_order: Number(e.target.value) }))} />
        </label>
        <label className="text-sm">
          <span className="label">Most an order can be ({symbol.trim()})</span>
          <input type="number" min={1} step="1" className="input" value={form.max_order} onChange={(e) => setForm((f) => ({ ...f, max_order: Number(e.target.value) }))} />
        </label>
      </section>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.contacts_only} onChange={(e) => setForm((f) => ({ ...f, contacts_only: e.target.checked }))} />
        Only my contacts can order
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary" disabled={pending} onClick={() => save()}>{pending ? "Saving…" : "Save"}</button>
        {message && <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`} role={message.ok ? "status" : "alert"}>{message.text}</p>}
      </div>
    </div>
  );
}
