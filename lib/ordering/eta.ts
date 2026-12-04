/**
 * When an order arrives. "As soon as possible" is the default (the business's own time for pickup or
 * delivery, from now); a time they ask for is kept. A delivery is a 15-minute window ("19:30–19:45"),
 * a pickup the time it's ready. The business confirms it when accepting, or needs more time: up to 15
 * minutes is just announced, more needs the customer's OK (or they're refunded). Pure; unit-tested.
 */
import type { Hours } from "./catalog";
import { localDay, localToday, pickupProblem, zonedToUtc } from "./pickup";

export type Way = "pickup" | "delivery";
/** When: from `at` (to `until`, for a delivery). `asap` when it was "as soon as possible". `later`: minutes added by the business. */
export type When = { at: string; until?: string; asap?: boolean; later?: number };

export const DELIVERY_WINDOW_MINUTES = 15;
/** A delay up to this is just announced; more needs the customer's OK. */
export const SMALL_DELAY_MINUTES = 15;
/** How long the customer has to OK a later time (then it's cancelled and refunded). */
export const CONFIRM_WITHIN_MS = 15 * 60_000;
/** What the business can add when accepting. */
export const LATER_CHOICES = [15, 30, 45, 60] as const;

const STEP_MS = 5 * 60_000;
const roundUp = (ms: number) => Math.ceil(ms / STEP_MS) * STEP_MS;

/** A time as a When: a delivery gets its 15-minute window. */
export function windowAt(at: Date, way: Way, asap = false): When {
  return {
    at: at.toISOString(),
    ...(way === "delivery" ? { until: new Date(at.getTime() + DELIVERY_WINDOW_MINUTES * 60_000).toISOString() } : {}),
    ...(asap ? { asap: true } : {}),
  };
}

/** As soon as possible: now plus the business's time for this (its notice), rounded up to 5 minutes. */
export const asapWhen = (now: Date, way: Way, noticeMinutes: number): When => windowAt(new Date(roundUp(now.getTime() + noticeMinutes * 60_000)), way, true);

/** "As soon as possible" stays possible: never earlier than the business can manage from now (approving and paying take a while). */
export function refreshed(w: When, way: Way, noticeMinutes: number, now: Date): When {
  if (!w.asap) return w;
  const soonest = roundUp(now.getTime() + noticeMinutes * 60_000);
  return Date.parse(w.at) >= soonest ? w : { ...windowAt(new Date(soonest), way, true), ...(w.later ? { later: w.later } : {}) };
}

/** The same order, `minutes` later. */
export function later(w: When, minutes: number): When {
  const shift = (iso: string) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();
  return { ...w, at: shift(w.at), ...(w.until ? { until: shift(w.until) } : {}), later: (w.later ?? 0) + minutes };
}

/** Just the When (from an order's fulfilment, which has more in it). */
export const whenOf = (f: { at?: string; until?: string; asap?: boolean; later?: number }): When | null =>
  f.at ? { at: f.at, ...(f.until ? { until: f.until } : {}), ...(f.asap ? { asap: true } : {}), ...(f.later ? { later: f.later } : {}) } : null;

const fmt = (timeZone: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone, ...o });
const hm = (iso: string, timeZone: string) => fmt(timeZone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
const dayOf = (iso: string, timeZone: string) => fmt(timeZone, { weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));
const times = (w: When, timeZone: string) => `${hm(w.at, timeZone)}${w.until ? `–${hm(w.until, timeZone)}` : ""}`;

/** "Fri 4 Dec, 19:30–19:45" (a pickup: "Fri 4 Dec, 19:10"). */
export const fullLabel = (w: When, timeZone: string) => `${dayOf(w.at, timeZone)}, ${times(w, timeZone)}`;

/** For the order card: "as soon as possible (around 19:30–19:45)", or "Fri 4 Dec, 19:30–19:45". */
export const whenLabel = (w: When, timeZone: string) => (w.asap ? `as soon as possible (around ${times(w, timeZone)})` : fullLabel(w, timeZone));

/** For a message now: "19:30–19:45" today, "Sat 5 Dec, 19:30–19:45" another day. */
export const timesLabel = (w: When, timeZone: string, now: Date) => (localToday(new Date(w.at), timeZone) === localToday(now, timeZone) ? times(w, timeZone) : fullLabel(w, timeZone));

/**
 * The soonest time that works, at or after `from` (and after the notice from now): within the hours,
 * up to 7 days ahead. Null when there's none. For "the earliest is …: shall I make it then?".
 */
export function soonestPossible(from: Date, s: { hours: Hours; notice_minutes: number; timezone: string }, now: Date): Date | null {
  const first = new Date(roundUp(Math.max(from.getTime(), now.getTime() + s.notice_minutes * 60_000)));
  const candidates = [first];
  for (let d = 0; d <= 8; d++) {
    const ymd = localToday(new Date(first.getTime() + d * 86_400_000), s.timezone);
    const noon = zonedToUtc(`${ymd}T12:00`, s.timezone);
    if (!noon) continue;
    for (const [open] of s.hours[localDay(noon, s.timezone)] ?? []) {
      const t = zonedToUtc(`${ymd}T${open}`, s.timezone);
      if (t && t.getTime() > first.getTime()) candidates.push(new Date(roundUp(t.getTime())));
    }
  }
  return candidates.sort((a, b) => a.getTime() - b.getTime()).find((c) => pickupProblem(c, s, now) === null) ?? null;
}

/** Capacity is counted per 15-minute window (":00", ":15", ":30", ":45"). */
export const SLOT_MINUTES = 15;
const SLOT_MS = SLOT_MINUTES * 60_000;
export const slotOf = (ms: number) => Math.floor(ms / SLOT_MS) * SLOT_MS;

/**
 * The same order, in a window with room: unchanged when there's no limit or its window isn't full;
 * otherwise the next window with room that the business's hours and notice allow (up to a day on).
 * `taken`: the times of the business's open orders. Null when there's no room at all.
 */
export function withRoom(w: When, way: Way, s: { hours: Hours; notice_minutes: number; timezone: string }, now: Date, taken: string[], capacity: number | null): When | null {
  if (!capacity) return w;
  const count = new Map<number, number>();
  for (const at of taken) { const t = Date.parse(at); if (!Number.isNaN(t)) count.set(slotOf(t), (count.get(slotOf(t)) ?? 0) + 1); }
  let at = Date.parse(w.at);
  for (let step = 0; step < 4 * 24 * 2; step++) {
    if (pickupProblem(new Date(at), s, now) !== null) {
      const next = soonestPossible(new Date(at), s, now);
      if (!next) return null;
      at = next.getTime();
      continue;
    }
    if ((count.get(slotOf(at)) ?? 0) < capacity) return at === Date.parse(w.at) ? w : { ...windowAt(new Date(at), way, w.asap), ...(w.later ? { later: w.later } : {}) };
    at = slotOf(at) + SLOT_MS;
  }
  return null;
}

/** "Yes", "ok", "sure, then": a yes to "shall I make it then?". */
export const isYes = (text: string) => text.trim().length <= 40 && /^(yes|yeah|yep|yup|ok|okay|sure|fine|please|go ahead|do it|perfect|great|sounds good|that works|that'?s (fine|ok|good|great)|then)\b/i.test(text.trim());

// ---------------------------------------------------------------- late orders

/** The business is reminded this long before a delivery's window if it isn't out yet. */
export const OUT_BY_MINUTES = 10;
/** The customer is told it's late this long after it was due. */
export const LATE_GRACE_MINUTES = 10;

/**
 * Is this order late, for each side? The business: a delivery not out 10 minutes before its window,
 * a pickup not ready at its time. The customer: 10 minutes after it was due (a delivery's window end,
 * or the arrival time the business gave when it went out; a pickup's time while it still isn't ready).
 */
export function lateness(o: { status: string; fulfilment: { type: string; at?: string; until?: string; eta?: string } }, now: Date): { business: boolean; customer: boolean } {
  const at = o.fulfilment.at ? Date.parse(o.fulfilment.at) : NaN;
  if (Number.isNaN(at)) return { business: false, customer: false };
  const t = now.getTime();
  const delivery = o.fulfilment.type === "delivery";
  const business = o.status === "accepted" && t >= (delivery ? at - OUT_BY_MINUTES * 60_000 : at);
  const due = delivery ? Date.parse((o.status === "ready" && o.fulfilment.eta) || o.fulfilment.until || o.fulfilment.at!) : at;
  const open = delivery ? o.status === "accepted" || o.status === "ready" : o.status === "accepted";
  return { business, customer: open && !Number.isNaN(due) && t >= due + LATE_GRACE_MINUTES * 60_000 };
}

// ---------------------------------------------------------------- how long orders really take

/** The times a business can set ("Ready for pickup in", "Delivered in"). */
export const NOTICE_CHOICES = [10, 15, 20, 25, 30, 35, 40, 45, 60, 90, 120];
/** Enough orders to say how long they really take. */
export const MIN_SAMPLES = 10;

/** The typical time (the median, to the nearest 5 minutes) of at least 10 orders; odd ones (over 4 hours) left out. */
export function typicalMinutes(samples: number[]): { minutes: number; orders: number } | null {
  const ok = samples.filter((m) => m > 0 && m <= 240).sort((a, b) => a - b);
  if (ok.length < MIN_SAMPLES) return null;
  const mid = Math.floor(ok.length / 2);
  const median = ok.length % 2 ? ok[mid] : (ok[mid - 1] + ok[mid]) / 2;
  return { minutes: Math.max(5, Math.round(median / 5) * 5), orders: ok.length };
}

/** What to suggest instead of the setting: the nearest choice to what really happens, if it's 10 minutes or more off. */
export function suggestedNotice(actual: number, setting: number): number | null {
  if (Math.abs(actual - setting) < 10) return null;
  const nearest = NOTICE_CHOICES.reduce((best, c) => (Math.abs(c - actual) < Math.abs(best - actual) ? c : best), NOTICE_CHOICES[0]);
  return nearest === setting ? null : nearest;
}
