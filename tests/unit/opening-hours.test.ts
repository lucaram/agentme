import { describe, expect, it } from "vitest";
import { formatHours, hasHours, hoursFromRead, readHoursText } from "@/lib/business/opening-hours";

const TRATTORIA = { tue: [["12:00", "15:00"], ["18:00", "23:00"]], wed: [["12:00", "15:00"], ["18:00", "23:00"]], thu: [["12:00", "15:00"], ["18:00", "23:00"]], fri: [["12:00", "15:00"], ["18:00", "23:00"]], sat: [["12:00", "15:00"], ["18:00", "23:00"]], sun: [["12:00", "15:00"], ["18:00", "23:00"]] } as const;

describe("opening hours", () => {
  it("writes them in words, grouping days with the same hours", () => {
    expect(formatHours(TRATTORIA as never)).toBe("Tue–Sun 12:00–15:00 and 18:00–23:00. Closed Monday.");
    expect(formatHours({ mon: [["09:00", "17:00"]], tue: [["09:00", "17:00"]], wed: [["09:00", "17:00"]], thu: [["09:00", "17:00"]], fri: [["09:00", "17:00"]], sat: [["10:00", "14:00"]] })).toBe("Mon–Fri 09:00–17:00, Sat 10:00–14:00. Closed Sunday.");
    const every = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["11:00", "22:00"]]]));
    expect(formatHours(every as never, "Kitchen closes at 21:30.")).toBe("Every day 11:00–22:00. Kitchen closes at 21:30.");
    expect(formatHours({ fri: [["18:00", "23:00"]], sat: [["18:00", "23:00"]] })).toBe("Fri, Sat 18:00–23:00. Closed Monday, Tuesday, Wednesday, Thursday and Sunday.");
    expect(formatHours({}, "By appointment")).toBe("By appointment");
    expect(hasHours({})).toBe(false);
  });

  it("reads hours written in words", () => {
    expect(readHoursText("Tue–Sun 12:00–15:00 and 18:00–23:00. Closed Mondays.")).toEqual({ ...TRATTORIA, mon: [] });
    expect(readHoursText("Mon-Fri 9am-5pm, Sat 10-2")).toEqual({ mon: [["09:00", "17:00"]], tue: [["09:00", "17:00"]], wed: [["09:00", "17:00"]], thu: [["09:00", "17:00"]], fri: [["09:00", "17:00"]], sat: [["10:00", "14:00"]] });
    expect(readHoursText("Open daily 7-11pm")).toEqual(Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["19:00", "23:00"]]])));
    expect(readHoursText("Weekends 10:00 to midnight")).toEqual({ sat: [["10:00", "23:59"]], sun: [["10:00", "23:59"]] });
    expect(readHoursText("Friday and Saturday 18.30-23.00")).toEqual({ fri: [["18:30", "23:00"]], sat: [["18:30", "23:00"]] });
  });

  it("doesn't guess when it can't read them", () => {
    expect(readHoursText("Please call us")).toBeNull();
    expect(readHoursText("Mon 9-10, 11-12, 13-14")).toBeNull(); // more than two windows a day
    expect(readHoursText("")).toBeNull();
  });

  it("takes what the model read, checked", () => {
    expect(hoursFromRead({ days: [{ day: "mon", from: "18:00", to: "22:00" }, { day: "mon", from: "12:00", to: "14:00" }], note: "" })).toEqual({ mon: [["12:00", "14:00"], ["18:00", "22:00"]] });
    expect(hoursFromRead({ days: [{ day: "mon", from: "22:00", to: "18:00" }], note: "" })).toBeNull();
    expect(hoursFromRead({ days: [], note: "By appointment" })).toBeNull();
  });
});
