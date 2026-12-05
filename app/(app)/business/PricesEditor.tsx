"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChatDialog } from "@/components/chat/ChatDialog";
import {
  COMMON_TAGS, PRICE_TYPES, PRICE_TYPE_LABEL, TAG_ICON, MAX_TAGS, durationText, formatPrice, groupItems, priceNote, priceText,
  type Item, type Kind, type PriceRow, type PriceType,
} from "@/lib/business/offerings-shared";
import { deleteItemAction, hideItemAction, saveItemAction, setSoldOutAction } from "./actions";
import { setOrderableAction } from "./ordering-actions";
import { ORDER_REASON_WHY, orderableReason } from "@/lib/ordering/catalog";

const NO_CATEGORY = "Other";
type Draft = {
  group_id: string | null; kind: Kind; category: string; item: string; description: string; tags: string[]; price_type: PriceType; currency: string;
  duration: string; needs_booking: boolean; options: { id: string | null; label: string; price: string }[];
};
/** More categories than this and they're chosen from a dropdown instead of chips. */
const CHIP_CATEGORIES = 5;
/** More items than this and the list scrolls in its own box. */
const LONG_LIST = 8;

const newDraft = (kind: Kind, currency: string): Draft => ({ group_id: null, kind, category: "", item: "", description: "", tags: [], price_type: "fixed", currency, duration: "", needs_booking: false, options: [{ id: null, label: "", price: "" }] });
const draftOf = (i: Item): Draft => ({
  group_id: i.group_id, kind: i.kind, category: i.category ?? "", item: i.item, description: i.description ?? "", tags: i.tags, price_type: i.price_type, currency: i.currency,
  duration: i.duration_minutes ? String(i.duration_minutes) : "", needs_booking: i.needs_booking,
  options: i.options.filter((o) => !o.hidden || i.hidden).map((o) => ({ id: o.id, label: o.label ?? "", price: o.price === null ? "" : String(o.price) })),
});

/** "Can't be ordered: no fixed price", with why on hover. */
function CantOrder({ reason }: { reason: string }) {
  return <span className="block text-[11px] text-amber-700 dark:text-amber-400" title={ORDER_REASON_WHY[reason]} data-testid="cant-order">Can&apos;t be ordered: {reason}</span>;
}

/** A number in the order strip that shows just those items (tap again for all). */
const PILL_TONE = {
  ok: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  muted: "border-border text-muted",
  warn: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
} as const;

/** One of the order strip's numbers: an icon and a colour for what it means; tap to show just those items. */
function StripFilter({ on, onClick, testId, tone, icon, count, children }: { on: boolean; onClick: () => void; testId: string; tone: keyof typeof PILL_TONE; icon: string; count: number; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} data-testid={testId}
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 transition hover:brightness-110 ${PILL_TONE[tone]} ${on ? "ring-1 ring-current" : ""}`}>
      <span aria-hidden>{icon}</span><b className="font-semibold">{count}</b> {children}
    </button>
  );
}

function Tag({ tag }: { tag: string }) {
  return <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px]">{TAG_ICON[tag] ? `${TAG_ICON[tag]} ` : ""}{tag}</span>;
}

/**
 * Products and services, as read from your website and documents: by category, one item with its options
 * ("10-inch £7.50 · 12-inch £8.50"), tags, and for services how they're priced, how long they take and
 * whether they need booking. Tap one to change anything.
 */
export function PricesEditor({ prices, ordering }: { prices: PriceRow[]; /** When the business takes orders: what can't be ordered (and why), and "Sold out today"; with "Only the items I choose", which items customers can order. */ ordering?: { enabled: boolean; menu: "all" | "some" } }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const items = useMemo(() => groupItems(prices), [prices]);
  const counts = { product: items.filter((i) => i.kind === "product").length, service: items.filter((i) => i.kind === "service").length };
  const [tab, setTab] = useState<Kind>(counts.product || !counts.service ? "product" : "service");
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<"on" | "left" | "blocked" | null>(null);
  const orders = Boolean(ordering?.enabled);
  // Why an item can't be ordered: shown whenever the order strip is (taking orders, or choosing items).
  const blocked = (i: Item) => (orders || ordering?.menu === "some" ? orderableReason(i) : null);
  // The time when this list was opened: "sold out today" lasts until tomorrow, so it is enough.
  const [openedAt] = useState(() => Date.now());
  const soldOutNow = (i: Item) => Boolean(i.sold_out_until && Date.parse(i.sold_out_until) > openedAt);
  const [category, setCategory] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const currency = items[0]?.currency ?? "GBP";

  // A tick shows straight away, until the saved list changes (it then agrees) or the save fails.
  const [ticked, setTicked] = useState<Record<string, { on: boolean; was: boolean }>>({});
  const isOn = (i: Item) => { const t = ticked[i.group_id]; return t && t.was === i.orderable ? t.on : i.orderable; };
  const inTab = items.filter((i) => i.kind === tab);
  const categories = [...new Set(inTab.map((i) => i.category ?? NO_CATEGORY))];
  const q = query.trim().toLowerCase();
  const shown = inTab.filter((i) => (show !== "on" || (!orderableReason(i) && (ordering?.menu !== "some" || isOn(i)))) && (show !== "blocked" || orderableReason(i)) && (show !== "left" || (!isOn(i) && !orderableReason(i))) && (!category || (i.category ?? NO_CATEGORY) === category) && (!q || `${i.item} ${i.category ?? ""} ${i.tags.join(" ")} ${i.options.map((o) => o.label ?? "").join(" ")}`.toLowerCase().includes(q)));
  const sections = categories.map((c) => [c, shown.filter((i) => (i.category ?? NO_CATEGORY) === c)] as const).filter(([, list]) => list.length);
  // A long list scrolls in its own box, so the page stays short.
  const long = inTab.length > LONG_LIST;
  const listBox = useRef<HTMLDivElement>(null);
  useEffect(() => { listBox.current?.scrollTo({ top: 0 }); }, [tab, category, query, show]);
  // "Only the items I choose" (Orders): each item says whether it's on the order menu, and a
  // selection mode ticks items on and off. Orders links here (#choose-orderable) to open it.
  const choosable = ordering?.menu === "some";
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    const check = () => { if (window.location.hash === "#choose-orderable") setChoosing(true); };
    check();
    window.addEventListener("hashchange", check);
    return () => window.removeEventListener("hashchange", check);
  }, []);
  // The order strip, for the tab you're on: three numbers that add up to it.
  const canBeOrdered = inTab.filter((i) => !orderableReason(i));
  const onMenu = choosable ? canBeOrdered.filter((i) => isOn(i)).length : canBeOrdered.length;
  const leftOut = canBeOrdered.length - onMenu;
  const cantOrder = inTab.length - canBeOrdered.length;
  // Why, most common first: "(no fixed price)", or "(no fixed price, hidden)".
  const whyNot = [...inTab.reduce((m, i) => { const r = orderableReason(i); return r ? m.set(r, (m.get(r) ?? 0) + 1) : m; }, new Map<string, number>())].sort((a, b) => b[1] - a[1]).map(([r]) => r).join(", ");
  const things = tab === "product" ? "products" : "services";
  const toChoose = (list: Item[]) => list.filter((i) => !isOn(i) && !orderableReason(i)).map((i) => i.group_id);
  const toClear = (list: Item[]) => list.filter((i) => isOn(i)).map((i) => i.group_id);
  const filtered = Boolean(category || q || show);
  const setOrderable = (ids: string[], on: boolean, ok: string) => {
    if (!ids.length) return;
    setTicked((t) => ({ ...t, ...Object.fromEntries(ids.map((id) => [id, { on, was: items.find((i) => i.group_id === id)?.orderable ?? false }])) }));
    act(async () => {
      const result = await setOrderableAction(ids, on);
      if (result.error) setTicked((t) => Object.fromEntries(Object.entries(t).filter(([id]) => !ids.includes(id))));
      return result;
    }, ok);
  };
  const allCategories = [...new Set(items.filter((i) => i.kind === (draft?.kind ?? tab)).flatMap((i) => (i.category ? [i.category] : [])))];

  const act = (fn: () => Promise<{ error?: string }>, ok?: string, close = false) =>
    start(async () => {
      const result = await fn();
      if (result.error) { setError(result.error); setMessage({ ok: false, text: result.error }); return; }
      setError(null);
      setMessage(ok ? { ok: true, text: ok } : null);
      if (close) setDraft(null);
      router.refresh();
    });

  const save = (d: Draft) => act(() => saveItemAction({
    group_id: d.group_id, kind: d.kind, category: d.category.trim() || null, item: d.item.trim(), description: d.description.trim() || null, tags: d.tags,
    price_type: d.price_type, currency: d.currency, duration_minutes: d.kind === "service" && d.duration.trim() ? Math.round(Number(d.duration)) || null : null, needs_booking: d.needs_booking,
    options: d.options.map((o) => ({ id: o.id, label: o.label.trim() || null, price: o.price.trim() === "" ? null : Number(o.price.replace(",", ".")) })),
  }), undefined, true);

  const editing = draft ? items.find((i) => i.group_id === draft.group_id) : undefined;
  const addButton = (where: "top") => (
    <button type="button" className="text-sm font-medium text-accent hover:underline" data-testid={`add-${tab}-${where}`} onClick={() => { setError(null); setDraft({ ...newDraft(tab, currency), category: category && category !== NO_CATEGORY ? category : "" }); }}>
      ＋ Add a {tab}
    </button>
  );
  const priced = draft ? draft.price_type !== "free" && draft.price_type !== "on_request" : true;

  return (
    <div className="space-y-4" data-testid="prices">
      <div role="tablist" aria-label="Products and services" className="flex gap-1 border-b border-border">
        {(["product", "service"] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} data-testid={`${k}s-tab`} onClick={() => { setTab(k); setCategory(null); }}
            className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm ${tab === k ? "border-accent font-semibold" : "border-transparent text-muted hover:text-foreground"}`}>
            {k === "product" ? "Products" : "Services"}
            <span className="rounded-full bg-accent-soft px-1.5 text-[11px] text-muted">{counts[k]}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {addButton("top")}
        {inTab.length > 6 && <input className="input w-auto min-w-40 flex-1 py-1.5 text-sm" placeholder={`Search ${things}`} aria-label="Search" value={query} onChange={(e) => setQuery(e.target.value)} />}
        {/* Many categories: one dropdown (chips would run off the edge). A few: chips, below. */}
        {categories.length > CHIP_CATEGORIES && (
          <select className="input w-auto max-w-full py-1.5 text-sm" aria-label="Category" data-testid="category-select"
            value={category ?? ""} onChange={(e) => setCategory(e.target.value || null)}>
            <option value="">All categories</option>
            {categories.map((c) => <option key={c} value={c}>{c} ({inTab.filter((i) => (i.category ?? NO_CATEGORY) === c).length})</option>)}
          </select>
        )}
      </div>
      {categories.length > 1 && categories.length <= CHIP_CATEGORIES && (
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto" aria-label="Categories">
          {[null, ...categories].map((c) => (
            <button key={c ?? "all"} type="button" aria-pressed={category === c} onClick={() => setCategory(c)}
              className={`shrink-0 rounded-full border px-3 py-1 text-xs ${category === c ? "border-accent bg-accent-soft font-medium" : "border-border text-muted hover:bg-accent-soft"}`}>
              {c ?? "All"}
            </button>
          ))}
        </div>
      )}

      {!inTab.length && (
        <p className="text-sm text-muted">
          {tab === "product" ? "No products yet. Add your menu above, or one product below." : "No services yet: a haircut, a repair, room hire, a lesson…"}
        </p>
      )}

      {(orders || choosable) && inTab.length > 0 && (
        <div id="choose-orderable" className={`scroll-mt-40 space-y-1.5 rounded-xl border px-3 py-2.5 text-sm ${choosing ? "border-accent/60 bg-accent-soft" : "border-border"}`} data-testid="order-strip">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">🛒 {choosing ? "Tick what customers can order" : "Order menu"}</span>
            {choosable && !choosing && (
              <button type="button" className="btn-ghost ml-auto border border-accent/50 px-3 py-1 text-xs font-medium text-accent" onClick={() => setChoosing(true)} data-testid="start-choosing">Choose items</button>
            )}
            {choosing && (
              <>
                <button type="button" className="ml-auto text-xs font-medium text-accent hover:underline disabled:opacity-40" disabled={!toChoose(shown).length}
                  onClick={() => setOrderable(toChoose(shown), true, `Added ${toChoose(shown).length} to your order menu.`)}>Choose all{filtered ? " shown" : ""}</button>
                <button type="button" className="text-xs text-muted hover:underline disabled:opacity-40" disabled={!toClear(shown).length}
                  onClick={() => setOrderable(toClear(shown), false, "Cleared.")}>Clear all{filtered ? " shown" : ""}</button>
                <button type="button" className="btn-primary px-4 py-1 text-xs" data-testid="done-choosing"
                  onClick={() => { setChoosing(false); if (window.location.hash === "#choose-orderable") window.history.replaceState(null, "", window.location.pathname + window.location.search); }}>Done</button>
              </>
            )}
          </div>
          {/* Three numbers that add up to the tab's total; the last two show just those items. */}
          <p className="flex flex-wrap items-center gap-1.5 text-xs" data-testid="order-counts">
            <StripFilter tone="ok" icon="✓" count={onMenu} on={show === "on"} onClick={() => setShow(show === "on" ? null : "on")} testId="show-on-menu">can be ordered</StripFilter>
            {choosable && leftOut > 0 && <StripFilter tone="muted" icon="–" count={leftOut} on={show === "left"} onClick={() => setShow(show === "left" ? null : "left")} testId="show-left-out">left out</StripFilter>}
            {cantOrder > 0 && <StripFilter tone="warn" icon="⚠" count={cantOrder} on={show === "blocked"} onClick={() => setShow(show === "blocked" ? null : "blocked")} testId="show-cant-order">can&apos;t be ordered ({whyNot})</StripFilter>}
          </p>
        </div>
      )}

      <div ref={listBox} data-testid="price-list"
        className={long ? "max-h-[65dvh] space-y-2 overflow-y-auto overscroll-contain rounded-2xl border border-border p-2" : "space-y-4"}>
      {sections.map(([name, items]) => (
        <details key={name} open className="card p-0" data-testid="price-category">
          {/* In the scroll box, the category's name stays at the top while you scroll through it. */}
          <summary className={`flex cursor-pointer list-none items-center justify-between rounded-t-2xl bg-surface px-4 py-2.5 [&::-webkit-details-marker]:hidden ${long ? "sticky -top-2 z-10 border-b border-border [details:not([open])>&]:rounded-b-2xl [details:not([open])>&]:border-b-0" : ""}`}>
            <span className="font-semibold">{name}</span>
            <span className="flex items-center gap-3">
              {choosable && choosing && (toChoose(items).length ? (
                <button type="button" className="text-xs font-medium text-accent hover:underline" disabled={pending} data-testid="choose-category"
                  onClick={(e) => { e.preventDefault(); setOrderable(toChoose(items), true, `Added ${name}.`); }}>Choose all</button>
              ) : toClear(items).length ? (
                <button type="button" className="text-xs text-muted hover:underline" disabled={pending} data-testid="clear-category"
                  onClick={(e) => { e.preventDefault(); setOrderable(toClear(items), false, `Cleared ${name}.`); }}>Clear</button>
              ) : null)}
              <span className="text-xs text-muted">{items.length}</span>
            </span>
          </summary>
          <ul className={`divide-y divide-border ${long ? "" : "border-t border-border"}`}>
            {items.map((i) => {
              const changed = i.options.find((o) => o.corrected && o.found_price !== null && o.price !== null && o.found_price !== o.price);
              return (
                <li key={i.group_id} className="flex items-stretch">
                  {choosable && choosing ? (
                    <label className={`flex min-w-0 flex-1 items-start gap-3 px-4 py-2.5 ${orderableReason(i) ? "opacity-60" : "cursor-pointer hover:bg-accent-soft"}`} data-testid="choose-item">
                      <input type="checkbox" className="mt-1" checked={isOn(i)} disabled={Boolean(orderableReason(i)) && !isOn(i)}
                        onChange={(e) => setOrderable([i.group_id], e.target.checked, e.target.checked ? `${i.item} can be ordered.` : `${i.item} is off your order menu.`)} />
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{i.item}</span>
                        <span className="text-sm text-muted"> · {i.options.filter((o) => !o.hidden || i.hidden).map((o) => `${o.label ? `${o.label} ` : ""}${priceText(o.price, i.price_type, i.currency)}`).join(" · ")}</span>
                        {orderableReason(i) && <CantOrder reason={orderableReason(i)!} />}
                      </span>
                    </label>
                  ) : (
                  <button type="button" className={`flex min-w-0 flex-1 items-start gap-3 px-4 py-2.5 text-left hover:bg-accent-soft ${i.hidden ? "opacity-50" : ""}`} onClick={() => { setError(null); setDraft(draftOf(i)); }} data-testid="price-item">
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{i.item}</span>
                        {i.tags.map((t) => <Tag key={t} tag={t} />)}
                      </span>
                      <span className="block text-sm">
                        {i.options.filter((o) => !o.hidden || i.hidden).map((o) => `${o.label ? `${o.label} ` : ""}${priceText(o.price, i.price_type, i.currency)}`).join(" · ")}
                        {i.kind === "service" && i.duration_minutes && <span className="text-muted"> · {durationText(i.duration_minutes)}</span>}
                        {i.kind === "service" && i.needs_booking && <span className="text-muted"> · booking needed</span>}
                      </span>
                      {i.description && <span className="block truncate text-xs text-muted">{i.description}</span>}
                      <span className="block text-[11px] text-muted">
                        {i.hidden ? "Hidden from your agent · " : ""}
                        {changed ? `Changed by you · the document says ${formatPrice(changed.found_price!, i.currency)}` : i.added ? "Added by you" : i.corrected ? "Changed by you" : i.source_label ?? ""}
                      </span>
                      {blocked(i) && !i.hidden && <CantOrder reason={blocked(i)!} />}
                      {choosable && !isOn(i) && !orderableReason(i) && <span className="block text-[11px] text-muted" data-testid="off-menu">Not on your order menu</span>}
                      {orders && soldOutNow(i) && <span className="block text-[11px] font-medium text-amber-700 dark:text-amber-400" data-testid="sold-out">Sold out today · back on sale tomorrow</span>}
                    </span>
                    <span className="mt-1 text-accent" aria-hidden>›</span>
                  </button>
                  )}
                  {orders && !choosing && !blocked(i) && !i.hidden && (
                    <button type="button" className="shrink-0 border-l border-border px-3 text-[11px] text-muted hover:bg-accent-soft hover:text-foreground" disabled={pending} data-testid="sold-out-toggle"
                      onClick={() => act(() => setSoldOutAction(i.group_id, !soldOutNow(i)), soldOutNow(i) ? `${i.item} is back on sale.` : `${i.item} is sold out until tomorrow.`)}>
                      {soldOutNow(i) ? "Back on sale" : "Sold out today"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      ))}
      </div>

      {message && !draft && <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`} role={message.ok ? "status" : "alert"}>{message.text}</p>}

      {draft && (
        <ChatDialog label={draft.group_id ? `Edit ${draft.item}` : `Add a ${draft.kind}`} onClose={() => setDraft(null)} presentation="sheet">
          <form className="space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); save(draft); }} data-testid="item-editor">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold">{draft.group_id ? "Edit" : "Add"}</h2>
              <button type="button" className="btn-ghost px-2" aria-label="Close" onClick={() => setDraft(null)}>✕</button>
            </div>
            <div className="flex gap-2" role="radiogroup" aria-label="Product or service">
              {(["product", "service"] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={draft.kind === k} onClick={() => setDraft({ ...draft, kind: k })}
                  className={`rounded-full border px-3 py-1 text-sm ${draft.kind === k ? "border-accent bg-accent-soft font-medium" : "border-border"}`}>{k === "product" ? "Product" : "Service"}</button>
              ))}
            </div>
            <label className="block space-y-1 text-sm"><span className="label">Name</span>
              <input className="input" required maxLength={120} placeholder={draft.kind === "product" ? "e.g. Margherita pizza" : "e.g. Men's haircut"} value={draft.item} onChange={(e) => setDraft({ ...draft, item: e.target.value })} />
            </label>
            <label className="block space-y-1 text-sm"><span className="label">Category</span>
              <input className="input" list="price-categories" maxLength={60} placeholder={draft.kind === "product" ? "e.g. Pizza" : "e.g. Cuts"} value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} />
              <datalist id="price-categories">{allCategories.map((c) => <option key={c} value={c} />)}</datalist>
            </label>

            <fieldset className="space-y-2">
              <legend className="label">Price</legend>
              <div className="flex flex-wrap gap-2">
                <select className="input w-auto" aria-label="How it's priced" value={draft.price_type} onChange={(e) => setDraft({ ...draft, price_type: e.target.value as PriceType })}>
                  {PRICE_TYPES.map((t) => <option key={t} value={t}>{PRICE_TYPE_LABEL[t]}</option>)}
                </select>
                {priced && (
                  <select className="input w-auto" aria-label="Currency" value={draft.currency} onChange={(e) => setDraft({ ...draft, currency: e.target.value })}>
                    {["GBP", "EUR", "USD"].map((c) => <option key={c}>{c}</option>)}
                  </select>
                )}
              </div>
              {draft.options.map((o, idx) => (
                <div key={idx} className="flex items-center gap-2" data-testid="item-option">
                  <input className="input min-w-0 flex-1" maxLength={60} aria-label={`Option ${idx + 1}`} placeholder={draft.options.length > 1 ? "Size or option, e.g. 12-inch" : "Size or option (optional)"} value={o.label}
                    onChange={(e) => setDraft({ ...draft, options: draft.options.map((x, j) => (j === idx ? { ...x, label: e.target.value } : x)) })} />
                  {priced && (
                    <input className="input w-24" inputMode="decimal" aria-label={`Price for option ${idx + 1}`} placeholder="8.50" required value={o.price}
                      onChange={(e) => setDraft({ ...draft, options: draft.options.map((x, j) => (j === idx ? { ...x, price: e.target.value } : x)) })} />
                  )}
                  {draft.options.length > 1 && <button type="button" className="btn-ghost px-2" aria-label={`Remove option ${idx + 1}`} onClick={() => setDraft({ ...draft, options: draft.options.filter((_, j) => j !== idx) })}>✕</button>}
                </div>
              ))}
              {draft.options.length < 12 && <button type="button" className="text-xs font-medium text-accent hover:underline" onClick={() => setDraft({ ...draft, options: [...draft.options, { id: null, label: "", price: "" }] })}>＋ Add an option (size, portion…)</button>}
            </fieldset>

            {draft.kind === "service" && (
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <label className="flex items-center gap-2"><span className="label">Takes</span>
                  <input className="input w-20" inputMode="numeric" aria-label="Duration in minutes" placeholder="45" value={draft.duration} onChange={(e) => setDraft({ ...draft, duration: e.target.value.replace(/[^\d]/g, "") })} />
                  <span className="text-muted">min</span>
                </label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={draft.needs_booking} onChange={(e) => setDraft({ ...draft, needs_booking: e.target.checked })} />Needs booking</label>
              </div>
            )}

            <fieldset className="space-y-2">
              <legend className="label">Tags</legend>
              <div className="flex flex-wrap gap-1.5">
                {[...COMMON_TAGS, ...draft.tags.filter((t) => !(COMMON_TAGS as readonly string[]).includes(t))].map((t) => {
                  const on = draft.tags.includes(t);
                  return (
                    <button key={t} type="button" aria-pressed={on} disabled={!on && draft.tags.length >= MAX_TAGS}
                      onClick={() => setDraft({ ...draft, tags: on ? draft.tags.filter((x) => x !== t) : [...draft.tags, t] })}
                      className={`rounded-full border px-2.5 py-1 text-xs ${on ? "border-accent bg-accent-soft font-medium" : "border-border text-muted"}`}>
                      {TAG_ICON[t] ? `${TAG_ICON[t]} ` : ""}{t}
                    </button>
                  );
                })}
                <input className="input w-36 py-1 text-xs" maxLength={30} placeholder="＋ Your own tag" aria-label="Your own tag"
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    const t = e.currentTarget.value.trim();
                    if (t && !draft.tags.some((x) => x.toLowerCase() === t.toLowerCase()) && draft.tags.length < MAX_TAGS) setDraft({ ...draft, tags: [...draft.tags, t] });
                    e.currentTarget.value = "";
                  }} />
              </div>
            </fieldset>
            <label className="block space-y-1 text-sm"><span className="label">Description (optional)</span>
              <input className="input" maxLength={200} placeholder={draft.kind === "product" ? "e.g. Tomato, mozzarella, basil" : "e.g. Wash, cut and style"} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </label>

            {editing && (
              <p className="text-xs text-muted">
                {editing.added ? "Added by you." : `Read from ${editing.source_label ?? "your documents"} · ${priceNote({ corrected: false, added: false, source_label: editing.source_label, read_at: editing.read_at }).replace(/^from [^,]+, /, "")}. What you change here wins over the document.`}
              </p>
            )}
            {error && <p className="text-sm text-danger" role="alert">{error}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn-primary" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
              <button type="button" className="btn-ghost" onClick={() => setDraft(null)}>Cancel</button>
              {editing && (
                <span className="ml-auto flex gap-2">
                  <button type="button" className="btn-ghost" disabled={pending} onClick={() => act(() => hideItemAction(editing.group_id, !editing.hidden), undefined, true)}>{editing.hidden ? "Show to agent" : "Hide from agent"}</button>
                  {editing.added && <button type="button" className="btn-ghost text-danger" disabled={pending} onClick={() => act(() => deleteItemAction(editing.group_id), undefined, true)}>Delete</button>}
                </span>
              )}
            </div>
          </form>
        </ChatDialog>
      )}
    </div>
  );
}
