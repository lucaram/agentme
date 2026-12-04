/**
 * Pickup times, in the business's own time zone: what "7pm on Friday" is as an instant, and whether
 * it's within its pickup hours and gives it enough notice. Pure; unit-tested.
 */
import { DAYS, type Day, type Hours, type OrderingSettings } from "./catalog";

const parts = (date: Date, timeZone: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" }).formatToParts(date).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, day: p.weekday.toLowerCase().slice(0, 3) as Day };
};

/** The business's local "2026-12-04T19:00" as a real instant (daylight saving included). */
export function zonedToUtc(local: string, timeZone: string): Date | null {
  const m = local.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/);
  if (!m) return null;
  const wanted = Date.parse(`${local}:00Z`);
  if (Number.isNaN(wanted)) return null;
  // Start from the same wall-clock time in UTC and correct by the zone's offset (twice, for the DST edge).
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const seen = parts(new Date(guess), timeZone);
    guess += wanted - Date.parse(`${seen.ymd}T${seen.hm}:00Z`);
  }
  const check = parts(new Date(guess), timeZone);
  return check.ymd === m[1] && check.hm === m[2] ? new Date(guess) : null;
}

/** The start of the business's next day (when "sold out today" and "paused until tomorrow" end). */
export function startOfNextDay(now: Date, timeZone: string): Date {
  const [y, m, d] = localToday(now, timeZone).split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return zonedToUtc(`${next}T00:00`, timeZone) ?? new Date(now.getTime() + 86_400_000);
}

/** "2026-12-04" in the business's zone, for telling the model what today is there. */
export const localToday = (now: Date, timeZone: string) => parts(now, timeZone).ymd;

/** The day of the week there ("fri"). */
export const localDay = (date: Date, timeZone: string) => parts(date, timeZone).day;

const DAY_NAME: Record<Day, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const windowsText = (w: [string, string][]) => w.map(([a, b]) => `${a}–${b}`).join(" and ");
const MAX_AHEAD_MS = 7 * 86_400_000;

/** Why this pickup (or delivery) time doesn't work, or null when it does. */
export function pickupProblem(at: Date, s: { hours: Hours; notice_minutes: number; timezone: string }, now: Date, way: "pickup" | "delivery" = "pickup"): string | null {
  const earliest = new Date(now.getTime() + s.notice_minutes * 60_000);
  if (at.getTime() < earliest.getTime()) return `They need ${s.notice_minutes} minutes' notice: the earliest ${way} is ${parts(earliest, s.timezone).hm}.`;
  if (at.getTime() > now.getTime() + MAX_AHEAD_MS) return "You can order up to 7 days ahead.";
  const local = parts(at, s.timezone);
  const windows = s.hours[local.day] ?? [];
  if (!windows.length) {
    const open = DAYS.filter((d) => s.hours[d]?.length).map((d) => DAY_NAME[d]);
    return `They don't ${way === "pickup" ? "do pickups" : "deliver"} on ${DAY_NAME[local.day]}${open.length ? ` (${way} days: ${open.join(", ")})` : ""}.`;
  }
  if (!windows.some(([from, to]) => local.hm >= from && local.hm <= to)) return `${way === "pickup" ? "Pickup" : "Delivery"} on ${DAY_NAME[local.day]} is ${windowsText(windows)}.`;
  return null;
}

/** The hours and notice that apply to this way of getting an order (plus the extra time while the business is busy). */
export const timesFor = (s: Pick<OrderingSettings, "hours" | "delivery_hours" | "notice_minutes" | "delivery_notice_minutes" | "timezone"> & { busy?: OrderingSettings["busy"] }, way: "pickup" | "delivery", now = new Date()) => {
  const extra = s.busy && Date.parse(s.busy.until) > now.getTime() ? s.busy.extra : 0;
  return way === "pickup" ? { hours: s.hours, notice_minutes: s.notice_minutes + extra, timezone: s.timezone } : { hours: s.delivery_hours, notice_minutes: s.delivery_notice_minutes + extra, timezone: s.timezone };
};

/** "Fri 4 Dec, 19:00" in the business's zone. */
export const pickupLabel = (at: Date, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at).replace(" at", ",");
