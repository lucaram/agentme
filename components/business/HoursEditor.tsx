"use client";

import { DAYS, type Day, type Hours } from "@/lib/ordering/catalog";

export const DAY_NAME: Record<Day, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

/** Opening windows for each day of the week (up to two a day); a day with none is closed. */
export function HoursEditor({ hours, onChange, testId, disabled = false }: { hours: Hours; onChange: (hours: Hours) => void; testId: string; disabled?: boolean }) {
  const setDay = (day: Day, windows: [string, string][]) => onChange({ ...hours, [day]: windows });
  return (
    <ul className="space-y-1.5">
      {DAYS.map((day) => {
        const windows = hours[day] ?? [];
        return (
          <li key={day} className="flex flex-wrap items-center gap-2 text-sm" data-testid={testId}>
            <span className="w-24 shrink-0">{DAY_NAME[day]}</span>
            {!windows.length ? (
              <button type="button" className="text-xs text-accent hover:underline" disabled={disabled} onClick={() => setDay(day, [["12:00", "21:00"]])}>Closed · add hours</button>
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
  );
}
