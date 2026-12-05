"use client";

import { DAYS, type Day, type Hours } from "@/lib/ordering/catalog";
import { ALL_DAY } from "@/lib/business/opening-hours";

export const DAY_NAME: Record<Day, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

const every = (windows: [string, string][]): Hours => Object.fromEntries(DAYS.map((d) => [d, windows]));

/** Monday to Friday, 9am to 5pm: the starting point when a business has no hours yet. */
export const WEEKDAYS_9_TO_5: Hours = Object.fromEntries(DAYS.map((d) => [d, d === "sat" || d === "sun" ? [] : [["09:00", "17:00"]]]));

/** Quick fills for the whole week: they set the days below, for the owner to adjust before saving. */
const PRESETS: { label: string; title?: string; fill: (hours: Hours) => Hours | null }[] = [
  { label: "Weekdays 9am–5pm", fill: () => WEEKDAYS_9_TO_5 },
  { label: "Open 24/7", fill: () => every([ALL_DAY]) },
  { label: "All evenings", title: "Every day, 6pm–11pm", fill: () => every([["18:00", "23:00"]]) },
  // The first open day's hours, on every day (null when no day is open yet).
  { label: "Same every day", fill: (hours) => { const first = DAYS.map((d) => hours[d] ?? []).find((w) => w.length); return first ? every(first) : null; } },
  { label: "Clear all", fill: () => ({}) },
];

/**
 * Opening windows for each day of the week (up to two a day); a day with none is closed.
 * With `presets`, quick fills for the whole week sit above the days.
 */
export function HoursEditor({ hours, onChange, testId, disabled = false, presets = false }: { hours: Hours; onChange: (hours: Hours) => void; testId: string; disabled?: boolean; presets?: boolean }) {
  const setDay = (day: Day, windows: [string, string][]) => onChange({ ...hours, [day]: windows });
  return (
    <div className="space-y-2">
      {presets && (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="hours-presets">
          <span className="text-xs text-muted">Quick fill:</span>
          {PRESETS.map((p) => {
            const filled = p.fill(hours);
            return (
              <button key={p.label} type="button" title={p.title} className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs hover:border-accent/60 hover:bg-accent-soft disabled:opacity-40"
                disabled={disabled || !filled} onClick={() => filled && onChange(filled)}>{p.label}</button>
            );
          })}
        </div>
      )}
      <ul className="space-y-1.5">
        {DAYS.map((day) => {
          const windows = hours[day] ?? [];
          return (
            <li key={day} className="flex min-h-8 flex-wrap items-center gap-2 text-sm" data-testid={testId}>
              <span className="w-24 shrink-0">{DAY_NAME[day]}</span>
              {!windows.length ? (
                <>
                  <span className="w-14 text-xs text-muted">Closed</span>
                  <button type="button" className="rounded-full border border-accent/50 px-2.5 py-0.5 text-xs font-medium text-accent hover:bg-accent-soft" disabled={disabled} onClick={() => setDay(day, [["12:00", "21:00"]])}>＋ Add hours</button>
                </>
              ) : (
                <>
                  {windows.map(([from, to], n) => (
                    <span key={n} className="flex items-center gap-1">
                      <input type="time" className="input w-auto py-1 text-sm" aria-label={`${DAY_NAME[day]} from`} value={from} disabled={disabled} onChange={(e) => setDay(day, windows.map((w, k) => (k === n ? [e.target.value, w[1]] : w)))} />
                      –
                      <input type="time" className="input w-auto py-1 text-sm" aria-label={`${DAY_NAME[day]} to`} value={to} disabled={disabled} onChange={(e) => setDay(day, windows.map((w, k) => (k === n ? [w[0], e.target.value] : w)))} />
                    </span>
                  ))}
                  {windows.length < 2 && <button type="button" className="text-xs text-accent hover:underline" disabled={disabled} onClick={() => setDay(day, [...windows, ["18:00", "22:00"]])}>+ time</button>}
                  <button type="button" className="text-xs text-muted hover:underline" disabled={disabled} onClick={() => setDay(day, [])}>Closed</button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
