import { describe, expect, it } from "vitest";
import { agentReadiness, findConflicts } from "@/lib/business/readiness";

const W = [["12:00", "15:00"], ["18:00", "23:00"]] as [string, string][];
const TUE_SUN = { tue: W, wed: W, thu: W, fri: W, sat: W, sun: W };

describe("how ready the agent is", () => {
  it("lists what it can answer and what's missing, with where to fix it", () => {
    const items = agentReadiness({ about: "Family-run Italian restaurant in Camden.", opening: TUE_SUN, hoursText: "", address: "", actions: 2, prices: 0 });
    expect(items.filter((i) => i.done).map((i) => i.label)).toEqual(["description", "opening hours", "how to book or contact you"]);
    expect(items.filter((i) => !i.done).map((i) => [i.todo, i.href])).toEqual([["Add your address", "#business-information"], ["Add your prices", "#prices-facilities"]]);
    // Hours written in words but not set day by day: check them.
    expect(agentReadiness({ about: "", opening: null, hoursText: "Tue–Sun 12–23", address: "", actions: 0, prices: 0 }).find((i) => i.key === "hours")!.todo).toBe("Check your opening hours");
  });
});

describe("where sources disagree", () => {
  const base = { opening: TUE_SUN, address: "12 High Street, London SW1A 1AA", website: null, ordering: null, dismissed: [] as string[] };

  it("the website's hours and address against yours", () => {
    const found = findConflicts({ ...base, website: { hours: "Mon–Sun 12:00–22:00", address: "12 High St London SW1A 1AA" } });
    expect(found).toHaveLength(1); // the same address, written differently, isn't a conflict
    expect(found[0]).toMatchObject({ kind: "hours_website", yours: "Tue–Sun 12:00–15:00 and 18:00–23:00. Closed Monday.", other: "Mon–Sun 12:00–22:00", fix: "Use the website's hours" });
    // The same hours in other words: no conflict. Hours that can't be read: no guess.
    expect(findConflicts({ ...base, website: { hours: "Tuesday to Sunday 12-3pm and 6-11pm. Closed Mondays.", address: "" } })).toEqual([]);
    expect(findConflicts({ ...base, website: { hours: "Ring for opening times", address: "" } })).toEqual([]);
    const moved = findConflicts({ ...base, website: { hours: "", address: "4 New Road, London NW1 2AB" } });
    expect(moved[0]).toMatchObject({ kind: "address_website", yours: "12 High Street, London SW1A 1AA", other: "4 New Road, London NW1 2AB" });
  });

  it("pickup and delivery times outside the opening hours", () => {
    const ordering = { enabled: true, pickup: true, delivery: true, pickupSameAsOpening: false, deliverySameAsPickup: false, pickupHours: { mon: [["12:00", "21:00"]] as [string, string][], tue: [["12:00", "15:00"]] as [string, string][] }, deliveryHours: { fri: [["18:00", "23:30"]] as [string, string][] } };
    const found = findConflicts({ ...base, ordering });
    expect(found.map((c) => [c.kind, c.other])).toEqual([
      ["pickup_closed", "Pickup on Monday (12:00–21:00), when you're closed"],
      ["delivery_closed", "Delivery on Friday (18:00–23:30)"],
    ]);
    // Following the opening hours, or not taking orders: nothing to flag.
    expect(findConflicts({ ...base, ordering: { ...ordering, pickupSameAsOpening: true, deliverySameAsPickup: true } })).toEqual([]);
    expect(findConflicts({ ...base, ordering: { ...ordering, enabled: false } })).toEqual([]);
  });

  it("'That's right' hides one until either side changes", () => {
    const website = { hours: "Mon–Sun 12:00–22:00", address: "" };
    const [conflict] = findConflicts({ ...base, website });
    expect(findConflicts({ ...base, website, dismissed: [conflict.key] })).toEqual([]);
    expect(findConflicts({ ...base, website: { ...website, hours: "Mon–Sun 11:00–22:00" }, dismissed: [conflict.key] })).toHaveLength(1);
  });
});
