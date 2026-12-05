import { describe, expect, it } from "vitest";
import { chartRows } from "@/lib/business/periods";

describe("dashboard chart rows", () => {
  const days = (n: number) => Array.from({ length: n }, (_, i) => ({ day: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), orders: 1, total: i }));
  it("keep days up to 90 days", () => {
    const { rows, weekly } = chartRows(days(90), 90);
    expect([rows.length, weekly]).toEqual([90, false]);
  });
  it("group 365 days into weeks, adding up the numbers and labelled by each week's first day", () => {
    const { rows, weekly } = chartRows(days(365), 365);
    expect(weekly).toBe(true);
    expect(rows).toHaveLength(53); // 52 full weeks and one day
    expect(rows[0]).toEqual({ day: "2026-01-01", orders: 7, total: 0 + 1 + 2 + 3 + 4 + 5 + 6 });
    expect(rows[1].day).toBe("2026-01-08");
    expect(rows.at(-1)).toEqual({ day: "2026-12-31", orders: 1, total: 364 });
  });
});
