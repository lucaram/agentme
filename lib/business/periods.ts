/** The dashboard periods, in days (the database accepts the same). */
export const DASHBOARD_PERIODS = [7, 30, 90, 365] as const;

/** Longer than this and charts show weeks instead of days (365 bars would be hairlines). */
export const WEEKLY_AFTER_DAYS = 90;

/**
 * Daily rows → one row per 7 days (labelled by its first day) for long periods; numbers are added up,
 * anything else is taken from the week's first day. Short periods stay daily. Pure; unit-tested.
 */
export function chartRows<T extends { day: string }>(daily: T[], days: number): { rows: T[]; weekly: boolean } {
  if (days <= WEEKLY_AFTER_DAYS) return { rows: daily, weekly: false };
  const rows: T[] = [];
  for (let i = 0; i < daily.length; i += 7) {
    const week = { ...daily[i] } as Record<string, unknown>;
    for (const row of daily.slice(i + 1, i + 7)) for (const [key, value] of Object.entries(row)) if (typeof value === "number") week[key] = (Number(week[key]) || 0) + value;
    rows.push(week as T);
  }
  return { rows, weekly: true };
}
