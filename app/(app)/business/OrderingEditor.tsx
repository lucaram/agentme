"use client";

import Link from "next/link";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { DAYS, parseAreas, type Hours } from "@/lib/ordering/catalog";
import { HoursEditor } from "@/components/business/HoursEditor";
import { PauseOrders } from "@/components/business/PauseOrders";
import { DeviceAlerts } from "@/components/alerts/DeviceAlerts";
import { SectionLink } from "@/components/SectionLink";
import { NOTICE_CHOICES, suggestedNotice } from "@/lib/ordering/eta";
import { connectStripeAction, disconnectStripeAction, saveOrderingAction, setOrderableAction, suggestDistrictsAction } from "./ordering-actions";

export type OrderingItem = { group_id: string; name: string; category: string | null; price: string; orderable: boolean; reason: string | null };
type Settings = {
  enabled: boolean; notice_minutes: number; min_order: number; max_order: number; hours: Hours; contacts_only: boolean; currency: string;
  pickup: boolean; delivery: boolean; delivery_areas: string; delivery_fee: number; delivery_min_order: number; delivery_notice_minutes: number; delivery_hours: Hours;
  pickup_same_as_opening: boolean; delivery_same_as_pickup: boolean; menu: "all" | "some";
  /** Most orders in any 15 minutes (null: no limit). */
  slot_capacity: number | null;
  /** A local courier on AGENTME that delivers for this business (null: none). */
  courier_partner_id: string | null;
};
export type Payments = { configured: boolean; connected: boolean; ready: boolean; /** Disconnected before (reconnecting uses the same account). */ disconnected?: boolean; /** Only the Owner connects and disconnects Stripe. */ owner?: boolean };

const NOTICE = NOTICE_CHOICES;
const CAPACITY = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20];
const noticeLabel = (m: number) => (m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`);
const open = (h: Hours) => DAYS.some((d) => h[d]?.length);

/** One step of the checklist: its number (or ✓ when done), what it is, and what's in it. */
function Step({ n, done, title, summary, children }: { n: number; done: boolean; title: string; summary: ReactNode; children?: ReactNode }) {
  return (
    <section className="space-y-3 rounded-xl border border-border p-3" aria-label={title} data-testid={`ordering-step-${n}`}>
      <div className="flex items-start gap-3">
        <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-semibold ${done ? "bg-accent text-white dark:text-black" : "bg-accent-soft"}`} aria-hidden>{done ? "✓" : n}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{n}. {title}{done && <span className="sr-only"> (done)</span>}</span>
          <span className="block text-xs text-muted">{summary}</span>
        </span>
      </div>
      {children}
    </section>
  );
}

/** "Same as …" or different times. */
function HoursChoice({ name, same, sameLabel, sameSummary, onSame, hours, onHours, testId }: { name: string; same: boolean; sameLabel: string; sameSummary: ReactNode; onSame: (same: boolean) => void; hours: Hours; onHours: (h: Hours) => void; testId: string }) {
  return (
    <div className="space-y-2 text-sm">
      <label className="flex items-start gap-2"><input type="radio" name={name} className="mt-1" checked={same} onChange={() => onSame(true)} /><span>{sameLabel}<span className="block text-xs text-muted">{sameSummary}</span></span></label>
      <label className="flex items-start gap-2"><input type="radio" name={name} className="mt-1" checked={!same} onChange={() => onSame(false)} data-testid={`${testId}-different`} /><span>Different hours</span></label>
      {!same && <div className="pl-6"><HoursEditor hours={hours} onChange={onHours} testId={testId} /></div>}
    </div>
  );
}

/**
 * Orders, as a short checklist: 1. Payments (Stripe), 2. Menu (everything on it, or some items),
 * 3. How (pickup and delivery, following your opening hours unless you set different ones). "Start
 * taking orders" is ready when all three are; the rest is under More options.
 */
export function OrderingEditor({ settings, items, payments, opening, pausedUntil = null, busy = null, learned = null, partners = [] }: { settings: Settings; /** Business contacts that could deliver for it. */ partners?: { id: string; handle: string; display_name: string }[]; items: OrderingItem[]; payments: Payments; opening: { hours: Hours; text: string }; pausedUntil?: string | null; busy?: { extra: number; until: string } | null; /** How long orders really take (see lib/orders/learned). */ learned?: { pickup: { minutes: number; orders: number } | null; delivery: { minutes: number; orders: number } | null } | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [form, setForm] = useState(settings);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState("");
  const symbol = settings.currency === "GBP" ? "£" : settings.currency === "EUR" ? "€" : settings.currency === "USD" ? "$" : `${settings.currency} `;
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setForm((f) => ({ ...f, [key]: value }));

  const run = (fn: () => Promise<{ error?: string; skipped?: number }>, ok: (r: { skipped?: number }) => string, failed?: () => void) =>
    start(async () => {
      const r = await fn();
      setMessage(r.error ? { ok: false, text: r.error } : { ok: true, text: ok(r) });
      if (r.error) failed?.();
      else router.refresh();
    });
  // How long orders really take, when it's 10 minutes or more off what customers are told: one click to use it.
  const tips = settings.enabled ? ([
    settings.pickup && learned?.pickup ? { key: "notice_minutes" as const, text: "pickups are actually ready in about", actual: learned.pickup, set: settings.notice_minutes } : null,
    settings.delivery && learned?.delivery ? { key: "delivery_notice_minutes" as const, text: "deliveries actually arrive in about", actual: learned.delivery, set: settings.delivery_notice_minutes } : null,
  ].flatMap((t) => { const to = t ? suggestedNotice(t.actual.minutes, t.set) : null; return t && to ? [{ ...t, to }] : []; })) : [];
  const applyLearned = (key: "notice_minutes" | "delivery_notice_minutes", value: number) => {
    const next = { ...form, [key]: value };
    setForm(next);
    run(() => saveOrderingAction({ ...next, enabled: settings.enabled, delivery_areas: parseAreas(next.delivery_areas).areas }), () => "Saved: customers are now told the new time.");
  };
  const save = (enabled = form.enabled) => {
    const areas = parseAreas(form.delivery_areas);
    if (areas.invalid.length) return setMessage({ ok: false, text: `These aren't postcode districts: ${areas.invalid.slice(0, 5).join(", ")}. Use the first half of a postcode, like SW1A or E1.` });
    run(() => saveOrderingAction({ ...form, enabled, delivery_areas: areas.areas }),
      () => (enabled && !settings.enabled ? "You're taking orders. They arrive in My Agent." : !enabled && settings.enabled ? "Orders are off. Customers' agents won't offer them." : "Saved."),
      () => setForm((f) => ({ ...f, enabled: settings.enabled })));
  };

  // What each step needs.
  const orderable = items.filter((i) => !i.reason).length;
  const chosen = items.filter((i) => i.orderable).length;
  const menuItems = form.menu === "all" ? orderable : chosen;
  const pickupHours = form.pickup_same_as_opening ? opening.hours : form.hours;
  const deliveryHours = form.delivery_same_as_pickup ? pickupHours : form.delivery_hours;
  const areas = parseAreas(form.delivery_areas).areas;
  const pickupReady = form.pickup && open(pickupHours);
  const deliveryReady = form.delivery && areas.length > 0 && open(deliveryHours);
  const steps = { payments: payments.ready, menu: menuItems > 0, how: (pickupReady || deliveryReady) && (!form.pickup || pickupReady) && (!form.delivery || deliveryReady) };
  const missing = [!steps.payments && "connect Stripe", !steps.menu && "choose what customers can order", !steps.how && "set up pickup or delivery"].filter(Boolean) as string[];
  const ready = !missing.length;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((i) => !q || `${i.name} ${i.category ?? ""}`.toLowerCase().includes(q));
  }, [items, query]);
  const byCategory = useMemo(() => {
    const groups = new Map<string, OrderingItem[]>();
    for (const i of shown) groups.set(i.category ?? "Other", [...(groups.get(i.category ?? "Other") ?? []), i]);
    return [...groups];
  }, [shown]);
  const canChoose = shown.filter((i) => !i.reason && !i.orderable).map((i) => i.group_id);

  const connectStripe = () =>
    start(async () => {
      setMessage(null);
      const r = await connectStripeAction();
      if (r.error || !r.url) return setMessage({ ok: false, text: r.error ?? "Couldn't reach Stripe just now." });
      window.location.assign(r.url);
    });
  const openingSummary = open(opening.hours) ? opening.text : <>No opening hours yet: <Link href="#about-business" className="text-accent underline">add them in About</Link></>;

  return (
    <div className="space-y-4" data-testid="ordering">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">Take orders through your agent</h3>
        <span className={`rounded-full px-2 py-0.5 text-xs ${settings.enabled && !pausedUntil ? "bg-accent text-white dark:text-black" : "bg-accent-soft"}`} data-testid="ordering-status">{settings.enabled ? (pausedUntil ? "Paused" : "Taking orders") : `${[steps.payments, steps.menu, steps.how].filter(Boolean).length} of 3 done`}</span>
      </div>
      {settings.enabled && <DeviceAlerts />}
      {settings.enabled && <PauseOrders pausedUntil={pausedUntil} busy={busy} />}
      {tips.map((t) => (
        <div key={t.key} className="rounded-xl border border-border p-3 text-sm" data-testid="learned-time">
          <p>⏱ Your {t.text} <b>{t.actual.minutes} min</b> (from your last {t.actual.orders} &quot;as soon as possible&quot; orders), but customers are told {noticeLabel(t.set)}{t.actual.minutes > t.set ? ", so they're often waiting longer than promised" : ""}.</p>
          <button type="button" className="btn-primary mt-2" disabled={pending} onClick={() => applyLearned(t.key, t.to)}>Tell customers {noticeLabel(t.to)}</button>
        </div>
      ))}
      <p className="hint">Customers order and pay through their agent; orders arrive in your My Agent, where you accept them.</p>

      <Step n={1} done={steps.payments} title="Payments" summary={!payments.configured ? "Payments aren't available on this AGENTME yet." : payments.ready ? "Stripe connected · customers pay when they order, straight to your Stripe account. AGENTME takes no fee." : payments.connected ? "Stripe needs a few more details before you can take payments." : "Every order is paid when it's placed, straight to your own Stripe account. AGENTME takes no fee."}>
        <div data-testid="stripe-status" className="flex flex-wrap gap-2 pl-10">
          {payments.configured && payments.owner === false && !payments.ready && <p className="text-xs text-muted" data-testid="stripe-owner-only">Only the Owner can connect Stripe.</p>}
          {payments.configured && (payments.owner !== false || payments.ready) && (payments.ready
            ? <a href="https://dashboard.stripe.com" target="_blank" rel="noopener noreferrer" className="btn-ghost px-3 py-1 text-xs">Open Stripe</a>
            : <button type="button" className="btn-primary px-3 py-1 text-xs" disabled={pending} onClick={connectStripe} data-testid="connect-stripe">{payments.connected ? "Finish setting up" : payments.disconnected ? "Reconnect Stripe" : "Connect Stripe"}</button>)}
          {payments.connected && payments.owner === false && <span className="self-center text-xs text-muted" data-testid="stripe-owner-only">Only the Owner can disconnect Stripe.</span>}
          {payments.connected && payments.owner !== false && (
            <button type="button" className="self-center text-xs text-muted underline hover:text-foreground" disabled={pending} data-testid="disconnect-stripe"
              onClick={() => {
                if (!window.confirm("Disconnect Stripe from AGENTME?\n\nYour agent will stop taking orders. Past payments and refunds stay in your Stripe account. You can reconnect any time, with the same account.")) return;
                run(() => disconnectStripeAction(), () => "Stripe is disconnected. Your agent has stopped taking orders.");
              }}>
              Disconnect Stripe
            </button>
          )}
        </div>
      </Step>

      <Step n={2} done={steps.menu} title="What customers can order" summary={form.menu === "all" ? `Everything with a fixed price · ${orderable} ${orderable === 1 ? "item" : "items"}` : `Only the items you choose · ${chosen} of ${orderable}`}>
        <div className="space-y-2 pl-10 text-sm">
          <label className="flex items-start gap-2"><input type="radio" name="menu" className="mt-1" checked={form.menu === "all"} onChange={() => set("menu", "all")} data-testid="menu-all" /><span>Everything in your Prices<span className="block text-xs text-muted">Everything with a fixed price. Items you add later are included automatically.</span></span></label>
          <label className="flex items-start gap-2"><input type="radio" name="menu" className="mt-1" checked={form.menu === "some"} onChange={() => set("menu", "some")} data-testid="menu-some" /><span>Only the items I choose</span></label>
          {!items.length && <p className="text-xs text-muted">Add your products and services in <Link href="/business/prices" className="text-accent underline">Prices</Link> first.</p>}
          {/* Every item that can be ordered is chosen: "everything" does the same, and includes new items too. */}
          {form.menu === "some" && orderable > 0 && chosen >= orderable && (
            <p className="rounded-xl bg-accent-soft px-3 py-2 text-xs" data-testid="menu-nudge">
              You&apos;ve chosen everything that can be ordered.{" "}
              <button type="button" className="font-medium text-accent underline" onClick={() => set("menu", "all")}>Switch to &ldquo;Everything in your Prices&rdquo;</button>{" "}
              so new items are included automatically{settings.enabled ? ", then Save changes" : ""}.
            </p>
          )}
          {form.menu === "some" && items.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="text-xs text-accent hover:underline disabled:opacity-40" disabled={pending || !canChoose.length} onClick={() => run(() => setOrderableAction(canChoose, true), (r) => `Added ${canChoose.length - (r.skipped ?? 0)}.`)}>Choose all{query ? " shown" : ""}</button>
                <button type="button" className="text-xs text-muted hover:underline disabled:opacity-40" disabled={pending || !chosen} onClick={() => run(() => setOrderableAction(items.filter((i) => i.orderable).map((i) => i.group_id), false), () => "Cleared.")}>Clear all</button>
                {items.length > 8 && <input className="input ml-auto w-auto min-w-0 flex-1 py-1 text-sm sm:max-w-56" placeholder="Search" aria-label="Search items" value={query} onChange={(e) => setQuery(e.target.value)} />}
              </div>
              <ul className="max-h-80 space-y-3 overflow-y-auto rounded-xl border border-border p-3">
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
            </div>
          )}
          {items.length > orderable && <p className="text-xs text-muted">{items.length - orderable} {items.length - orderable === 1 ? "item can't" : "items can't"} be ordered (no fixed price, or hidden). Fix them in <SectionLink id="prices-facilities" className="text-accent underline">Prices</SectionLink>.</p>}
        </div>
      </Step>

      <Step n={3} done={steps.how} title="How customers get it" summary={[form.pickup && (pickupReady ? "Pickup" : "Pickup: needs hours"), form.delivery && (deliveryReady ? `Delivery to ${areas.slice(0, 4).join(", ")}${areas.length > 4 ? "…" : ""}` : "Delivery: needs areas and hours")].filter(Boolean).join(" · ") || "Choose pickup, delivery or both"}>
        <div className="space-y-3 pl-10">
          <div className="space-y-2">
            <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={form.pickup} onChange={(e) => set("pickup", e.target.checked)} data-testid="ordering-pickup" />Pickup</label>
            {form.pickup && <HoursChoice name="pickup-hours" same={form.pickup_same_as_opening} sameLabel="Same as opening hours" sameSummary={openingSummary} onSame={(v) => set("pickup_same_as_opening", v)} hours={form.hours} onHours={(h) => set("hours", h)} testId="pickup-day" />}
          </div>
          <div className="space-y-2" data-testid="ordering-delivery-section">
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={form.delivery} onChange={(e) => set("delivery", e.target.checked)} data-testid="ordering-delivery" />
              <span><span className="block font-medium">Delivery</span><span className="block text-xs text-muted">Your own staff deliver. For each delivery you get the customer&apos;s name, address and a phone number, for that order only; they&apos;re removed after 90 days.</span></span>
            </label>
            {form.delivery && (
              <div className="space-y-3">
                <label className="block text-sm">
                  <span className="label">Postcode districts you deliver to</span>
                  <input className="input" value={form.delivery_areas} onChange={(e) => set("delivery_areas", e.target.value)} placeholder="SW1A, SW1V, SW3" data-testid="delivery-areas" />
                  <span className="hint">The first half of a postcode, separated by commas.</span>
                </label>
                <button type="button" className="text-xs font-medium text-accent hover:underline disabled:opacity-50" disabled={pending} data-testid="suggest-districts"
                  onClick={() => start(async () => {
                    setMessage(null);
                    const r = await suggestDistrictsAction();
                    if (r.error || !r.districts) return setMessage({ ok: false, text: r.error ?? "Couldn't find districts near you just now." });
                    const merged = [...new Set([...parseAreas(form.delivery_areas).areas, ...r.districts])];
                    set("delivery_areas", merged.join(", "));
                    setMessage({ ok: true, text: `Added districts near you: ${r.districts.join(", ")}. Remove any you don't deliver to, then Save.` });
                  })}>
                  📍 Suggest districts near you
                </button>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-sm"><span className="label">Delivery fee ({symbol.trim()})</span><input type="number" min={0} step="0.5" className="input" value={form.delivery_fee} onChange={(e) => set("delivery_fee", Number(e.target.value))} data-testid="delivery-fee" /></label>
                  <label className="text-sm"><span className="label">Minimum for delivery ({symbol.trim()})</span><input type="number" min={0} step="0.5" className="input" value={form.delivery_min_order} onChange={(e) => set("delivery_min_order", Number(e.target.value))} /></label>
                </div>
                <label className="block text-sm"><span className="label">Who delivers?</span>
                  <select className="input" value={form.courier_partner_id ?? ""} onChange={(e) => set("courier_partner_id", e.target.value || null)} data-testid="courier-partner">
                    <option value="">Our own staff, or a courier we book</option>
                    {partners.map((p) => <option key={p.id} value={p.id}>Our courier partner: {p.display_name} (@{p.handle})</option>)}
                  </select>
                  <span className="mt-1 block text-xs text-muted">{partners.length
                    ? "A courier partner on AGENTME gets each delivery as a job in its My Agent when you accept an order, and updates your customer as it goes. If it can't take one, you're told straight away."
                    : "A local courier on AGENTME can deliver for you: add it as a contact, then choose it here."}</span>
                </label>
                <HoursChoice name="delivery-hours" same={form.delivery_same_as_pickup} sameLabel={form.pickup ? "Same as pickup hours" : "Same as opening hours"} sameSummary={form.pickup && !form.pickup_same_as_opening ? "The pickup hours above" : openingSummary} onSame={(v) => set("delivery_same_as_pickup", v)} hours={form.delivery_hours} onHours={(h) => set("delivery_hours", h)} testId="delivery-day" />
              </div>
            )}
          </div>
        </div>
      </Step>

      <details className="rounded-xl border border-border p-3" data-testid="ordering-more">
        <summary className="cursor-pointer text-sm font-medium">More options <span className="font-normal text-muted">· how long orders take, how many at once, order limits, who can order</span></summary>
        <div className="space-y-3 pt-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm"><span className="label">Ready for pickup in</span><select className="input" value={form.notice_minutes} onChange={(e) => set("notice_minutes", Number(e.target.value))}>{NOTICE.map((m) => <option key={m} value={m}>{noticeLabel(m)}</option>)}</select></label>
            <label className="text-sm"><span className="label">Delivered in (order to door)</span><select className="input" value={form.delivery_notice_minutes} onChange={(e) => set("delivery_notice_minutes", Number(e.target.value))}>{NOTICE.map((m) => <option key={m} value={m}>{noticeLabel(m)}</option>)}</select></label>
            <label className="text-sm sm:col-span-2"><span className="label">Most orders in any 15 minutes</span><select className="input" value={form.slot_capacity ?? ""} onChange={(e) => set("slot_capacity", e.target.value ? Number(e.target.value) : null)} data-testid="slot-capacity"><option value="">No limit</option>{CAPACITY.map((n) => <option key={n} value={n}>{n} {n === 1 ? "order" : "orders"}</option>)}</select><span className="mt-1 block text-xs text-muted">Pickup and delivery together. When that many are due in the same 15 minutes, customers are offered the next time with room.</span></label>
            <label className="text-sm"><span className="label">Minimum order ({symbol.trim()})</span><input type="number" min={0} step="0.5" className="input" value={form.min_order} onChange={(e) => set("min_order", Number(e.target.value))} /></label>
            <label className="text-sm"><span className="label">Most an order can be ({symbol.trim()})</span><input type="number" min={1} step="1" className="input" value={form.max_order} onChange={(e) => set("max_order", Number(e.target.value))} /></label>
          </div>
          <p className="text-xs text-muted" data-testid="ordering-timing-hint">Customers who order &quot;as soon as possible&quot; are told to expect it this long after they order (a delivery as a 15-minute window). You confirm the time when you accept, or add time if you&apos;re busy.</p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.contacts_only} onChange={(e) => set("contacts_only", e.target.checked)} />Only my contacts can order</label>
        </div>
      </details>

      <div className="space-y-2">
        {settings.enabled ? (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary" disabled={pending} onClick={() => save()}>{pending ? "Saving…" : "Save changes"}</button>
            <button type="button" className="btn-ghost" disabled={pending} onClick={() => save(false)} data-testid="stop-orders">Stop taking orders</button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary" disabled={pending || !ready} onClick={() => save(true)} data-testid="start-orders">{pending ? "Saving…" : "Start taking orders"}</button>
            <button type="button" className="btn-ghost" disabled={pending} onClick={() => save(false)}>Save for later</button>
          </div>
        )}
        {!settings.enabled && !ready && <p className="text-xs text-muted" data-testid="ordering-missing">Still to do: {missing.join(", ")}.</p>}
        {message && <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`} role={message.ok ? "status" : "alert"}>{message.text}</p>}
      </div>
    </div>
  );
}
