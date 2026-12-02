/**
 * "How ready is your agent?": what it can answer customers about, and what's missing (each with where to
 * fix it); and where two of the business's own sources disagree (its website and what it set here, or
 * its pickup/delivery times and its opening hours), so the agent never has to pick one. Pure; unit-tested.
 */
import { createHash } from "node:crypto";
import { DAYS, type Day, type Hours } from "@/lib/ordering/catalog";
import { formatHours, hasHours, readHoursText } from "./opening-hours";

export type ReadinessItem = { key: string; label: string; done: boolean; /** What to do, when not done. */ todo: string; href: string };

export function agentReadiness(b: { about: string; opening: Hours | null; hoursText: string; address: string; actions: number; prices: number }): ReadinessItem[] {
  return [
    { key: "about", label: "description", done: b.about.trim().length >= 30, todo: "Describe your business", href: "#about-business" },
    { key: "hours", label: "opening hours", done: hasHours(b.opening), todo: b.hoursText.trim() ? "Check your opening hours" : "Add your opening hours", href: "#about-business" },
    { key: "address", label: "address", done: Boolean(b.address.trim()), todo: "Add your address", href: "#business-information" },
    { key: "actions", label: "how to book or contact you", done: b.actions > 0, todo: "Add a way to book or contact you", href: "#book-or-order" },
    { key: "prices", label: "prices", done: b.prices > 0, todo: "Add your prices", href: "#prices-facilities" },
  ];
}

// ---------------------------------------------------------------- where sources disagree

export type Conflict = {
  /** Stable for these two values: dismissing it hides it until one of them changes. */
  key: string;
  kind: "hours_website" | "address_website" | "pickup_closed" | "delivery_closed";
  title: string;
  yours: string;
  other: string;
  /** The fix offered besides "That's right" (keep as it is). */
  fix: string;
};

const digest = (...parts: string[]) => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 16);
const DAY_NAME: Record<Day, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const sameHours = (a: Hours, b: Hours) => DAYS.every((d) => JSON.stringify(a[d] ?? []) === JSON.stringify(b[d] ?? []));
/** "12 High St, London SW1A 1AA" ~ "12 High Street London sw1a1aa": compared without case, punctuation or spaces (St/Street alike). */
const addressKey = (s: string) => s.toLowerCase().replace(/\bstreet\b/g, "st").replace(/\broad\b/g, "rd").replace(/\bavenue\b/g, "ave").replace(/[^a-z0-9]/g, "");

/** Days a set of pickup/delivery hours has times outside the opening hours: "Monday (12:00–21:00)". */
function outsideOpening(times: Hours, opening: Hours): string[] {
  const out: string[] = [];
  for (const d of DAYS) {
    const windows = times[d] ?? [];
    if (!windows.length) continue;
    const open = opening[d] ?? [];
    const inside = windows.every(([from, to]) => open.some(([a, b]) => from >= a && to <= b));
    if (!inside) out.push(`${DAY_NAME[d]} (${windows.map(([a, b]) => `${a}–${b}`).join(", ")})${open.length ? "" : ", when you're closed"}`);
  }
  return out;
}

export function findConflicts(b: {
  opening: Hours | null; address: string;
  website: { hours: string; address: string } | null;
  ordering: { enabled: boolean; pickup: boolean; delivery: boolean; pickupSameAsOpening: boolean; deliverySameAsPickup: boolean; pickupHours: Hours; deliveryHours: Hours } | null;
  dismissed: string[];
}): Conflict[] {
  const found: Conflict[] = [];
  // The website says other opening hours (when they can be read reliably).
  if (b.website?.hours && hasHours(b.opening)) {
    const theirs = readHoursText(b.website.hours);
    if (theirs && !sameHours(theirs, b.opening!)) {
      found.push({ key: `hours_website:${digest(JSON.stringify(b.opening), b.website.hours)}`, kind: "hours_website", title: "Your website shows different opening hours", yours: formatHours(b.opening!), other: b.website.hours, fix: "Use the website's hours" });
    }
  }
  // The website gives another address.
  if (b.website?.address && b.address.trim() && addressKey(b.website.address) !== addressKey(b.address)) {
    found.push({ key: `address_website:${digest(b.address, b.website.address)}`, kind: "address_website", title: "Your website shows a different address", yours: b.address.trim(), other: b.website.address, fix: "Use the website's address" });
  }
  // Pickup or delivery times set differently, outside the opening hours.
  const o = b.ordering;
  if (o?.enabled && hasHours(b.opening)) {
    if (o.pickup && !o.pickupSameAsOpening) {
      const days = outsideOpening(o.pickupHours, b.opening!);
      if (days.length) found.push({ key: `pickup_closed:${digest(JSON.stringify(o.pickupHours), JSON.stringify(b.opening))}`, kind: "pickup_closed", title: "Pickup is set for times you're closed", yours: formatHours(b.opening!), other: `Pickup on ${days.join("; ")}`, fix: "Use your opening hours for pickup" });
    }
    if (o.delivery && !o.deliverySameAsPickup) {
      const days = outsideOpening(o.deliveryHours, b.opening!);
      if (days.length) found.push({ key: `delivery_closed:${digest(JSON.stringify(o.deliveryHours), JSON.stringify(b.opening))}`, kind: "delivery_closed", title: "Delivery is set for times you're closed", yours: formatHours(b.opening!), other: `Delivery on ${days.join("; ")}`, fix: "Use your pickup hours for delivery" });
    }
  }
  return found.filter((c) => !b.dismissed.includes(c.key));
}
