import { describe, expect, it } from "vitest";
import { asapWhen, fullLabel, isYes, lateness, later, refreshed, slotOf, soonestPossible, suggestedNotice, timesLabel, typicalMinutes, whenLabel, whenOf, windowAt, withRoom } from "@/lib/ordering/eta";
import { timesFor } from "@/lib/ordering/pickup";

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

  it("most orders per 15 minutes: a full window moves the order to the next one with room", () => {
    const s = { hours: HOURS, notice_minutes: 45, timezone: TZ };
    const asap = asapWhen(NOW, "delivery", 45); // 19:30–19:45
    expect(withRoom(asap, "delivery", s, NOW, ["2026-12-04T19:31:00.000Z"], null)).toBe(asap);
    expect(withRoom(asap, "delivery", s, NOW, ["2026-12-04T19:31:00.000Z"], 2)).toBe(asap);
    // 19:30 window full (2 of 2), 19:45 full too: 20:00–20:15, still "as soon as possible".
    const taken = ["2026-12-04T19:30:00.000Z", "2026-12-04T19:40:00.000Z", "2026-12-04T19:45:00.000Z", "2026-12-04T19:50:00.000Z", "2026-12-04T20:20:00.000Z"];
    expect(withRoom(asap, "delivery", s, NOW, taken, 2)).toEqual({ at: "2026-12-04T20:00:00.000Z", until: "2026-12-04T20:15:00.000Z", asap: true });
    // Full right up to closing (22:00 is the last time): Saturday at noon.
    const late = windowAt(new Date("2026-12-04T21:45:00Z"), "pickup");
    expect(withRoom(late, "pickup", s, new Date("2026-12-04T20:00:00Z"), ["2026-12-04T21:45:00.000Z"], 1)).toEqual({ at: "2026-12-04T22:00:00.000Z" });
    expect(withRoom(late, "pickup", s, new Date("2026-12-04T20:00:00Z"), ["2026-12-04T21:45:00.000Z", "2026-12-04T22:00:00.000Z"], 1)).toEqual({ at: "2026-12-05T12:00:00.000Z" });
    expect(slotOf(Date.parse("2026-12-04T19:44:59Z"))).toBe(Date.parse("2026-12-04T19:30:00Z"));
  });

  it("busy: new orders need more notice while it lasts", () => {
    const s = { hours: HOURS, delivery_hours: HOURS, notice_minutes: 20, delivery_notice_minutes: 45, timezone: TZ };
    expect(timesFor({ ...s, busy: { extra: 30, until: "2026-12-04T19:42:00Z" } }, "pickup", NOW).notice_minutes).toBe(50);
    expect(timesFor({ ...s, busy: { extra: 15, until: "2026-12-04T19:42:00Z" } }, "delivery", NOW).notice_minutes).toBe(60);
    expect(timesFor({ ...s, busy: { extra: 30, until: "2026-12-04T18:00:00Z" } }, "pickup", NOW).notice_minutes).toBe(20);
    expect(timesFor(s, "delivery", NOW).notice_minutes).toBe(45);
  });

  it("hears a yes", () => {
    for (const yes of ["yes", "Yes please", "ok", "sure, then", "that's fine", "sounds good"]) expect(isYes(yes)).toBe(true);
    for (const no of ["no", "at 8pm instead", "can you make it 9?", "yes but make it 2 margheritas and a tiramisu and a coke please"]) expect(isYes(no)).toBe(false);
  });
});

describe("late orders, and how long orders really take", () => {
  const d = (type: string, status: string, f: Record<string, string> = {}) => ({ status, fulfilment: { type, at: "2026-12-04T19:30:00.000Z", ...(type === "delivery" ? { until: "2026-12-04T19:45:00.000Z" } : {}), ...f } });
  const at = (hm: string) => new Date(`2026-12-04T${hm}:00Z`);
  it("the business is reminded: a delivery not out 10 minutes before its window, a pickup not ready at its time", () => {
    expect(lateness(d("delivery", "accepted"), at("19:19")).business).toBe(false);
    expect(lateness(d("delivery", "accepted"), at("19:20")).business).toBe(true);
    expect(lateness(d("delivery", "ready"), at("19:40")).business).toBe(false);
    expect(lateness(d("pickup", "accepted"), at("19:29")).business).toBe(false);
    expect(lateness(d("pickup", "accepted"), at("19:30")).business).toBe(true);
  });
  it("the customer is told 10 minutes after it was due (a delivery's window end, or the arrival time given)", () => {
    expect(lateness(d("delivery", "accepted"), at("19:54")).customer).toBe(false);
    expect(lateness(d("delivery", "accepted"), at("19:55")).customer).toBe(true);
    expect(lateness(d("delivery", "ready", { eta: "2026-12-04T20:10:00.000Z" }), at("20:00")).customer).toBe(false);
    expect(lateness(d("delivery", "ready", { eta: "2026-12-04T20:10:00.000Z" }), at("20:20")).customer).toBe(true);
    expect(lateness(d("pickup", "accepted"), at("19:40")).customer).toBe(true);
    // A pickup that's ready is waiting for the customer: not late.
    expect(lateness(d("pickup", "ready"), at("21:00"))).toEqual({ business: false, customer: false });
    expect(lateness(d("delivery", "collected"), at("21:00"))).toEqual({ business: false, customer: false });
  });
  it("the typical time: the median of 10 or more orders (odd ones left out), to the nearest 5 minutes", () => {
    expect(typicalMinutes([30, 31, 33, 35, 36, 38, 40, 41, 44])).toBeNull();
    expect(typicalMinutes([30, 31, 33, 35, 36, 38, 40, 41, 44, 50, 900, -3])).toEqual({ minutes: 35, orders: 10 });
    expect(typicalMinutes(Array(12).fill(12))).toEqual({ minutes: 10, orders: 12 });
  });
  it("suggests only a real difference (10 minutes or more), as one of the choices", () => {
    expect(suggestedNotice(38, 30)).toBeNull();
    expect(suggestedNotice(40, 30)).toBe(40);
    expect(suggestedNotice(35, 20)).toBe(35);
    expect(suggestedNotice(70, 45)).toBe(60);
    expect(suggestedNotice(10, 45)).toBe(10);
    expect(suggestedNotice(50, 45)).toBeNull();
  });
});
