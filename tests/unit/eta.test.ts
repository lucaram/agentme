import { describe, expect, it } from "vitest";
import { asapWhen, fullLabel, isYes, later, refreshed, soonestPossible, timesLabel, whenLabel, whenOf, windowAt } from "@/lib/ordering/eta";

const TZ = "Europe/London";
// Friday 4 December 2026, 18:42 in London (GMT, so UTC too).
const NOW = new Date("2026-12-04T18:42:00Z");
const HOURS = { fri: [["12:00", "14:00"], ["18:00", "22:00"]] as [string, string][], sat: [["12:00", "22:00"]] as [string, string][] };

describe("when an order arrives", () => {
  it("as soon as possible: the business's time from now, rounded up to 5 minutes; a delivery is a 15-minute window", () => {
    expect(asapWhen(NOW, "delivery", 45)).toEqual({ at: "2026-12-04T19:30:00.000Z", until: "2026-12-04T19:45:00.000Z", asap: true });
    expect(asapWhen(NOW, "pickup", 20)).toEqual({ at: "2026-12-04T19:05:00.000Z", asap: true });
    expect(windowAt(new Date("2026-12-04T20:00:00Z"), "delivery")).toEqual({ at: "2026-12-04T20:00:00.000Z", until: "2026-12-04T20:15:00.000Z" });
  });

  it("reads well, in the business's time zone", () => {
    const asap = asapWhen(NOW, "delivery", 45);
    expect(whenLabel(asap, TZ)).toBe("as soon as possible (around 19:30–19:45)");
    expect(whenLabel(windowAt(new Date("2026-12-05T13:00:00Z"), "delivery"), TZ)).toBe("Sat 5 Dec, 13:00–13:15");
    expect(fullLabel(windowAt(new Date("2026-12-04T19:00:00Z"), "pickup"), TZ)).toBe("Fri 4 Dec, 19:00");
    expect(timesLabel(asap, TZ, NOW)).toBe("19:30–19:45");
    expect(timesLabel(windowAt(new Date("2026-12-05T13:00:00Z"), "delivery"), TZ, NOW)).toBe("Sat 5 Dec, 13:00–13:15");
  });

  it("'as soon as possible' stays possible while it's approved and paid; a chosen time never moves", () => {
    const asap = asapWhen(NOW, "delivery", 45);
    expect(refreshed(asap, "delivery", 45, new Date("2026-12-04T18:44:00Z"))).toEqual(asap);
    expect(refreshed(asap, "delivery", 45, new Date("2026-12-04T18:52:00Z"))).toEqual({ at: "2026-12-04T19:40:00.000Z", until: "2026-12-04T19:55:00.000Z", asap: true });
    const chosen = windowAt(new Date("2026-12-04T19:00:00Z"), "delivery");
    expect(refreshed(chosen, "delivery", 45, new Date("2026-12-04T18:52:00Z"))).toBe(chosen);
  });

  it("more time from the business shifts the whole window and remembers by how much", () => {
    const w = later(asapWhen(NOW, "delivery", 45), 15);
    expect(w).toEqual({ at: "2026-12-04T19:45:00.000Z", until: "2026-12-04T20:00:00.000Z", asap: true, later: 15 });
    expect(whenOf({ at: w.at, until: w.until, asap: true, later: 15 })).toEqual(w);
    expect(whenOf({})).toBeNull();
  });

  it("when it isn't possible, the soonest time that is", () => {
    const s = { hours: HOURS, notice_minutes: 45, timezone: TZ };
    // Friday 14:30: closed until 18:00.
    expect(soonestPossible(new Date("2026-12-04T15:15:00Z"), s, new Date("2026-12-04T14:30:00Z"))?.toISOString()).toBe("2026-12-04T18:00:00.000Z");
    // Friday 21:50: too late tonight, so Saturday at noon.
    expect(soonestPossible(new Date("2026-12-04T22:35:00Z"), s, new Date("2026-12-04T21:50:00Z"))?.toISOString()).toBe("2026-12-05T12:00:00.000Z");
    // Asked for 18:50 with 45 minutes' notice at 18:42: 19:30.
    expect(soonestPossible(new Date("2026-12-04T18:50:00Z"), s, NOW)?.toISOString()).toBe("2026-12-04T19:30:00.000Z");
    // No hours at all: nothing.
    expect(soonestPossible(NOW, { ...s, hours: {} }, NOW)).toBeNull();
  });

  it("hears a yes", () => {
    for (const yes of ["yes", "Yes please", "ok", "sure, then", "that's fine", "sounds good"]) expect(isYes(yes)).toBe(true);
    for (const no of ["no", "at 8pm instead", "can you make it 9?", "yes but make it 2 margheritas and a tiramisu and a coke please"]) expect(isYes(no)).toBe(false);
  });
});
