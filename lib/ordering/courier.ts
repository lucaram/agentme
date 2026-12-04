/**
 * Who delivers an order: the business's own staff, or a courier service it booked (Uber Direct,
 * Deliveroo, Just Eat, Stuart, a local courier…), with a tracking link if it has one. Any courier
 * works: the business books it as it always does and tells AGENTME who and where to track it. The
 * customer sees the same steps whoever delivers. Pure; unit-tested.
 */

/** The ones offered in the list (anything else: "Other", by name). */
export const COURIER_SERVICES = ["Uber Direct", "Deliveroo", "Just Eat", "Stuart", "A local courier"] as const;

export type Courier = { own: boolean; name: string; tracking_url?: string };

const NAME_MAX = 40;
const URL_MAX = 500;

/** "uber.com" from a tracking link: shown next to it, so customers see where it goes. */
export function siteOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./i, ""); } catch { return ""; }
}

/** A tracking link the business typed, if it's safe to show customers: https only, a real address. */
export function trackingLink(text: string | undefined | null): string | null | "invalid" {
  const t = (text ?? "").trim();
  if (!t) return null;
  if (t.length > URL_MAX) return "invalid";
  try {
    const url = new URL(t);
    if (url.protocol !== "https:" || !url.hostname.includes(".") || url.username || url.password) return "invalid";
    return url.toString();
  } catch {
    return "invalid";
  }
}

/** What the business entered, checked: own staff, or a service by name (with an optional tracking link). */
export function courierFrom(input: { own?: boolean; name?: string; tracking_url?: string } | null | undefined): { courier: Courier } | { error: string } {
  if (!input) return { error: "Say who's delivering it." };
  const tracking = trackingLink(input.tracking_url);
  if (tracking === "invalid") return { error: "The tracking link must be a full https:// address." };
  const name = (input.name ?? "").replace(/\s+/g, " ").trim();
  if (!input.own && !name) return { error: "Which courier service is delivering it?" };
  if (name.length > NAME_MAX) return { error: `Keep the courier's name to ${NAME_MAX} characters.` };
  return { courier: { own: Boolean(input.own), name: input.own ? "own staff" : name, ...(tracking ? { tracking_url: tracking } : {}) } };
}
