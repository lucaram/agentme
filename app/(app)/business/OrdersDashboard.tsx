import Link from "next/link";
import type { OrderStats } from "@/lib/orders/stats";

const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const pct = (part: number, total: number) => (total ? Math.round(part / total * 100) : 0);

/**
 * Orders, in the Customer dashboard: what came in and what it came to, how orders ended, how fast you
 * accept, pickup or delivery, best sellers, and what's open right now (handled in My Agent).
 */
export function OrdersDashboard({ stats: s, days }: { stats: OrderStats; days: number }) {
  const m = (minor: number) => money(minor, s.currency);
  const change = s.previous === s.received ? "Same as the previous period" : s.previous ? `${Math.abs(Math.round((s.received - s.previous) / s.previous * 100))}% ${s.received > s.previous ? "more" : "fewer"} than the previous period` : s.received ? "None in the previous period" : "No orders in this period";
  const openNow = s.open.toAccept + s.open.preparing + s.open.ready;
  const top = Math.max(1, ...s.daily.map((d) => d.orders));
  const barWidth = 640 / s.daily.length;
  const ended = s.collected + s.delivered + s.refunded.count;
  return (
    <section className="space-y-4" aria-label="Orders" data-testid="orders-dashboard">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="hint">Paid orders received in these {days} days. Amounts include delivery fees.</p>
        <Link href="/inbox" className="btn-primary">Handle orders in My Agent</Link>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="orders-metrics">
        <Tile title="Orders received" value={String(s.received)} detail={change} />
        <Tile title="Takings" value={m(s.takings)} detail={s.refunds ? `${m(s.gross)} paid · ${m(s.refunds)} refunded` : "Nothing refunded"} accent href="https://dashboard.stripe.com" link="Payouts in Stripe" testId="orders-takings" />
        <Tile title="Average order" value={s.received ? m(s.average) : "—"} detail={s.received ? `Across ${s.received} ${s.received === 1 ? "order" : "orders"}` : "No orders yet"} />
        <Tile title="Open now" value={String(openNow)} detail={openNow ? [s.open.toAccept && `${s.open.toAccept} to accept`, s.open.preparing && `${s.open.preparing} being prepared`, s.open.ready && `${s.open.ready} ready`].filter(Boolean).join(" · ") : "Nothing waiting"} warn={s.open.toAccept > 0} href={openNow ? "/inbox" : undefined} link="Handle in My Agent" testId="orders-open-now" />
      </div>

      <section className="space-y-2" aria-label="Orders over time">
        <p className="text-sm font-medium">Orders over time</p>
        <svg viewBox="0 0 720 150" role="img" aria-label={`Paid orders each day over ${days} days`} className="w-full">
          <line x1="42" x2="696" y1="120" y2="120" stroke="currentColor" opacity=".15" />
          <text x="34" y="124" textAnchor="end" fill="currentColor" fontSize="10" opacity=".6">0</text>
          <text x="34" y="24" textAnchor="end" fill="currentColor" fontSize="10" opacity=".6">{top}</text>
          {s.daily.map((d, i) => { const h = d.orders / top * 100; return <rect key={d.day} x={48 + i * barWidth} y={120 - h} width={Math.max(1, barWidth - 2)} height={h} rx="2" fill="#34d399"><title>{`${day(d.day)}: ${d.orders} ${d.orders === 1 ? "order" : "orders"}`}</title></rect>; })}
          {[0, Math.floor((s.daily.length - 1) / 2), s.daily.length - 1].map((i) => <text key={i} x={48 + i * barWidth} y="142" textAnchor={i === 0 ? "start" : i === s.daily.length - 1 ? "end" : "middle"} fill="currentColor" fontSize="11" opacity=".6">{day(s.daily[i].day)}</text>)}
        </svg>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-2" aria-label="How orders ended">
          <p className="text-sm font-medium">How they went</p>
          <dl className="grid grid-cols-2 gap-2 text-sm" data-testid="orders-outcomes">
            <Stat label="🛍️ Collected" value={s.collected} />
            <Stat label="🏠 Delivered" value={s.delivered} />
            <Stat label="↩️ Refunded" value={s.refunded.count} note={s.refunded.count ? [s.refunded.declined && `${s.refunded.declined} declined by you`, s.refunded.expired && `${s.refunded.expired} not accepted in time`, s.refunded.customer && `${s.refunded.customer} cancelled by the customer`, s.refunded.other && `${s.refunded.other} other`].filter(Boolean).join(" · ") : undefined} />
            <Stat label="💳 Not paid" value={s.unpaid} note="Payment pages opened but not finished" />
            <Stat label="👍 Accepted" value={s.acceptRate === null ? "—" : `${s.acceptRate}%`} note="Of the orders you answered (or let expire)" />
            <Stat label="⏱️ Time to accept" value={s.medianAcceptMinutes === null ? "—" : `${s.medianAcceptMinutes} min`} note="Typical (median), after payment" />
          </dl>
          {ended > 0 && <p className="hint">{pct(s.collected + s.delivered, ended)}% of finished orders were collected or delivered.</p>}
        </section>
        <section className="space-y-3" aria-label="Pickup, delivery and best sellers">
          <div>
            <p className="text-sm font-medium">Pickup or delivery</p>
            <div className="mt-2 flex h-3 overflow-hidden rounded-full bg-accent-soft" aria-hidden>
              <div className="bg-[#34d399]" style={{ width: `${pct(s.pickup, s.received)}%` }} />
              <div className="bg-[#60a5fa]" style={{ width: `${pct(s.delivery, s.received)}%` }} />
            </div>
            <p className="mt-1 text-xs text-muted" data-testid="orders-split">Pickup {s.pickup} ({pct(s.pickup, s.received)}%) · Delivery {s.delivery} ({pct(s.delivery, s.received)}%)</p>
          </div>
          <div>
            <p className="text-sm font-medium">Best sellers</p>
            {s.best.length ? (
              <ol className="mt-2 space-y-2" data-testid="orders-best">
                {s.best.map((b) => (
                  <li key={b.title}>
                    <div className="mb-1 flex justify-between gap-3 text-sm"><span className="break-words">{b.title}</span><b>{b.quantity}</b></div>
                    <div className="h-2 rounded-full bg-accent-soft"><div className="h-2 rounded-full bg-accent" style={{ width: `${pct(b.quantity, s.best[0].quantity)}%` }} /></div>
                  </li>
                ))}
              </ol>
            ) : <p className="hint mt-1">Nothing sold in this period yet.</p>}
          </div>
        </section>
      </div>
    </section>
  );
}

/** A figure; with `href`, a tile you can open ("Handle in My Agent ›"): only where there's something to do or manage. */
function Tile({ title, value, detail, accent = false, warn = false, href, link, testId }: { title: string; value: string; detail: string; accent?: boolean; warn?: boolean; href?: string; link?: string; testId?: string }) {
  const look = `block rounded-2xl border p-4 ${warn ? "border-amber-500/40 bg-amber-500/10" : accent ? "border-accent/40 bg-accent-soft/20" : "border-border"}`;
  const body = <><p className="text-xs text-muted">{title}</p><p className="my-2 text-2xl font-semibold sm:text-3xl">{value}</p><p className="text-xs text-muted">{detail}</p>{href && link && <p className="mt-1 text-xs font-medium text-accent">{link} ›</p>}</>;
  if (!href) return <div className={look} data-testid={testId}>{body}</div>;
  return href.startsWith("http")
    ? <a href={href} target="_blank" rel="noopener noreferrer" className={`${look} transition hover:border-accent`} data-testid={testId}>{body}</a>
    : <Link href={href} className={`${look} transition hover:border-accent`} data-testid={testId}>{body}</Link>;
}

function Stat({ label, value, note }: { label: string; value: number | string; note?: string }) {
  return <div className="rounded-xl bg-accent-soft/30 px-3 py-2"><dt className="text-xs font-semibold">{label}</dt><dd className="text-xl font-semibold">{value}</dd>{note && <dd className="text-[11px] text-muted">{note}</dd>}</div>;
}
