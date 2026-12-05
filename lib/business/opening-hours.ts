/**
 * Opening hours, entered once (My Business → About) and used everywhere: by your agent when customers
 * ask, on your public page, and for pickup and delivery times. Kept day by day; the plain-text version
 * ("Tue–Sun 12:00–15:00 and 18:00–23:00. Closed Monday.") is written from it. Older free-text hours are
 * read into days once, for the owner to confirm. Pure; unit-tested.
 */
import { z } from "zod";
import { DAYS, HoursSchema, type Day, type Hours } from "@/lib/ordering/catalog";

const SHORT: Record<Day, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const LONG: Record<Day, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
/** Open all day: midnight to 23:59 (the latest a window can end). */
export const ALL_DAY: [string, string] = ["00:00", "23:59"];
const allDay = (w: [string, string][]) => w.length === 1 && w[0][0] === ALL_DAY[0] && w[0][1] === ALL_DAY[1];
const windowsText = (w: [string, string][]) => (allDay(w) ? "open 24 hours" : w.map(([a, b]) => `${a}–${b}`).join(" and "));

/** "Tue–Sun 12:00–15:00 and 18:00–23:00. Closed Monday." (days with the same hours grouped; the week runs Monday to Sunday). */
export function formatHours(hours: Hours, note = ""): string {
  const key = (d: Day) => JSON.stringify(hours[d] ?? []);
  const runs: { from: Day; to: Day; windows: [string, string][] }[] = [];
  for (const d of DAYS) {
    const last = runs.at(-1);
    if (last && key(last.to) === key(d) && DAYS.indexOf(d) === DAYS.indexOf(last.to) + 1) last.to = d;
    else runs.push({ from: d, to: d, windows: hours[d] ?? [] });
  }
  const span = (r: { from: Day; to: Day }) => (r.from === r.to ? SHORT[r.from] : DAYS.indexOf(r.to) === DAYS.indexOf(r.from) + 1 ? `${SHORT[r.from]}, ${SHORT[r.to]}` : `${SHORT[r.from]}–${SHORT[r.to]}`);
  const open = runs.filter((r) => r.windows.length);
  const closed = DAYS.filter((d) => !hours[d]?.length);
  if (!open.length) return note.trim();
  const everyDay = open.length === 1 && open[0].from === "mon" && open[0].to === "sun";
  const openText = everyDay && allDay(open[0].windows) ? "Open 24 hours, every day"
    : everyDay ? `Every day ${windowsText(open[0].windows)}` : open.map((r) => `${span(r)} ${windowsText(r.windows)}`).join(", ");
  const closedText = closed.length ? ` Closed ${closed.map((d) => LONG[d]).join(", ").replace(/, ([^,]*)$/, " and $1")}.` : "";
  return `${openText}.${closedText}${note.trim() ? ` ${note.trim()}` : ""}`;
}

/** Is any day open? */
export const hasHours = (hours: Hours | null | undefined) => Boolean(hours && DAYS.some((d) => hours[d]?.length));

// ---------------------------------------------------------------- reading older free-text hours

const DAY_WORD: [RegExp, Day][] = [
  [/^mon(day)?s?$/, "mon"], [/^tue(s|sday)?s?$/, "tue"], [/^wed(nesday)?s?$/, "wed"], [/^thu(r|rs|rsday)?s?$/, "thu"],
  [/^fri(day)?s?$/, "fri"], [/^sat(urday)?s?$/, "sat"], [/^sun(day)?s?$/, "sun"],
];
const dayOf = (word: string): Day | null => DAY_WORD.find(([re]) => re.test(word))?.[1] ?? null;
const range = (a: Day, b: Day): Day[] => { const i = DAYS.indexOf(a), j = DAYS.indexOf(b); return i <= j ? DAYS.slice(i, j + 1) : [...DAYS.slice(i), ...DAYS.slice(0, j + 1)]; };

/** "7pm" → 19:00, "12.30" → 12:30, "midnight" → 23:59. */
function clock(h: string, m: string | undefined, ampm: string | undefined): number | null {
  let hour = Number(h);
  const min = Number(m ?? 0);
  if (hour > 24 || min > 59) return null;
  if (ampm === "pm" && hour < 12) hour += 12;
  if (ampm === "am" && hour === 12) hour = 0;
  return hour * 60 + min;
}
const hhmm = (mins: number) => (mins >= 24 * 60 ? "23:59" : `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`);

/** The days a piece of text names: "tue-sun", "mon, wed", "weekdays", "daily". */
function daysIn(text: string): Day[] {
  if (/\b(daily|every ?day|7 days|seven days)\b/.test(text)) return [...DAYS];
  const out = new Set<Day>();
  if (/\bweekdays?\b/.test(text)) range("mon", "fri").forEach((d) => out.add(d));
  if (/\bweekends?\b/.test(text)) ["sat", "sun"].forEach((d) => out.add(d as Day));
  const words = text.match(/[a-z]+(?:\s*-\s*[a-z]+)?/g) ?? [];
  for (const w of words) {
    const [a, b] = w.split(/\s*-\s*/);
    const from = dayOf(a), to = b ? dayOf(b) : null;
    if (from && to) range(from, to).forEach((d) => out.add(d));
    else if (from) out.add(from);
  }
  return [...out];
}

/**
 * Read hours written in words ("Tue–Sun 12:00–15:00 and 18:00–23:00. Closed Mondays.", "Mon-Fri 9am-5pm,
 * Sat 10-2"). Null when it can't be read with confidence (the model reads it then).
 */
export function readHoursText(text: string): Hours | null {
  // "Open 24/7", "24 hours a day, 7 days a week": every day, all day.
  if (/^\s*(open\s+)?(24\s*\/\s*7|24 hours(,| a day,?)? (7 days a week|every day|daily))\.?\s*$/i.test(text)) return Object.fromEntries(DAYS.map((d) => [d, [ALL_DAY]]));
  const clean = text.toLowerCase().replace(/[–—]/g, "-").replace(/\bto\b|\buntil\b|\btill\b/g, "-").replace(/\bnoon\b/g, "12pm").replace(/\bmidnight\b/g, "24:00");
  // One part per sentence, or per comma that starts a new set of days.
  const parts = clean.split(/\.(?!\d)|[;\n]|,(?=\s*(?:mon|tue|wed|thu|fri|sat|sun|weekday|weekend|daily|every|closed))/).map((p) => p.trim()).filter(Boolean);
  const hours: Hours = {};
  let found = false;
  for (const part of parts) {
    const times = [...part.matchAll(/(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*-\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?/g)];
    const named = daysIn(part.replace(/(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*-\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?/g, " "));
    if (/\bclosed\b/.test(part) && !times.length) {
      for (const d of named) hours[d] = [];
      if (named.length) found = true;
      continue;
    }
    if (!times.length) continue;
    const windows: [string, string][] = [];
    for (const t of times) {
      let end = clock(t[4], t[5], t[6]);
      // "7-11pm": the start shares the end's pm (when that keeps it before the end).
      let startAmpm = t[3];
      if (!startAmpm && t[6] === "pm" && end !== null && Number(t[1]) < 12 && (Number(t[1]) + 12) * 60 < end) startAmpm = "pm";
      const start = clock(t[1], t[2], startAmpm);
      // "10-2": an end before the start (with no am/pm) is in the afternoon.
      if (start === null || end === null) return null;
      if (end <= start && !t[6] && end < 12 * 60) end += 12 * 60;
      if (end <= start) return null;
      windows.push([hhmm(start), hhmm(end)]);
    }
    if (windows.length > 2) return null;
    for (const d of named.length ? named : DAYS) hours[d] = windows;
    found = true;
  }
  if (!found || !hasHours(hours)) return null;
  const checked = HoursSchema.safeParse(hours);
  return checked.success ? checked.data : null;
}

/** What the model returns when it reads hours the plain reader couldn't. */
export const HoursReadSchema = z.object({
  days: z.array(z.object({ day: z.enum(DAYS), from: z.string().describe("HH:MM, 24-hour"), to: z.string().describe("HH:MM, 24-hour; 23:59 for midnight") })).describe("One entry per opening window (up to two a day). Leave closed days out."),
  note: z.string().describe("Anything that isn't a weekly time (e.g. 'Kitchen closes 30 minutes earlier', 'Closed bank holidays'); empty if none."),
});
export function hoursFromRead(read: z.infer<typeof HoursReadSchema>): Hours | null {
  const hours: Hours = {};
  for (const w of read.days) (hours[w.day] ??= []).push([w.from, w.to]);
  for (const d of DAYS) hours[d]?.sort((a, b) => a[0].localeCompare(b[0]));
  const checked = HoursSchema.safeParse(hours);
  return checked.success && hasHours(checked.data) ? checked.data : null;
}
