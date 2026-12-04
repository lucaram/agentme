/**
 * Ordering from a business named without its @ ("order some chicken from Trattoria"): the name said, the
 * businesses it could be, which one an answer picks, and the area that tells them apart ("London SW1A").
 * Never a guess: the caller orders only when exactly one business the person knows matches. Pure;
 * unit-tested.
 */
import { addressPostcode } from "./delivery";

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[’']/g, "'");

/** "I'd like…", "order…", "deliver…": they want to order something. */
export const wantsToOrder = (text: string) => /\b(order|get me|i'?d like|i would like|i want|i'll have|deliver|pick ?up|collect)\b/i.test(fold(text));

/** The business named after "from" or "at" ("…from Trattoria Sole for pickup at 7" → "trattoria sole"), or null. */
export function namedBusiness(text: string): string | null {
  if (/@[a-z0-9_]{3,}/i.test(text)) return null;
  const m = fold(text).match(/\b(?:from|at)\s+((?:the\s+)?[a-z0-9][a-z0-9&'.-]*(?:\s+[a-z0-9][a-z0-9&'.-]*){0,3})/);
  if (!m) return null;
  // Stop at what follows the name: "for pickup", "at 7", "please", a time, a comma.
  const name = m[1].replace(/^the\s+/, "").split(/\s+(?:for|at|by|on|to|please|tonight|today|tomorrow|now|asap|pickup|delivery|and|with|around|about)\b/)[0]
    .replace(/[.,!?]+$/, "").trim();
  if (!name || /^\d/.test(name) || /^(home|work|the|my|our|your|\d+(:\d+)?(am|pm)?)$/.test(name) || name.length < 3) return null;
  return name;
}

/** Businesses the name could be: its @handle, or its name as whole words ("trattoria" ~ "Trattoria Sole"). */
export function businessesNamed<T extends { handle: string; display_name: string }>(name: string, businesses: T[]): T[] {
  const n = fold(name).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!n) return [];
  const slug = n.replace(/ /g, "");
  return businesses.filter((b) => {
    const display = fold(b.display_name).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
    return b.handle.toLowerCase() === slug || b.handle.toLowerCase() === n.replace(/ /g, "_")
      || new RegExp(`(^| )${n}( |$)`).test(display) || (display.length >= 4 && new RegExp(`(^| )${display}( |$)`).test(n));
  });
}

/** Where a business is, to tell similar names apart: "London SW1A" from "1 Parliament Street, London SW1A 2AA". */
export function businessArea(address: string | null | undefined): string {
  const parts = String(address ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return "";
  const last = parts[parts.length - 1];
  const { postcode, district } = addressPostcode(last);
  if (postcode && district) {
    const town = last.replace(postcode, "").trim() || parts[parts.length - 2] || "";
    return [town, district].filter(Boolean).join(" ");
  }
  return /^(uk|united kingdom|england|scotland|wales|gb)$/i.test(last) && parts.length > 1 ? parts[parts.length - 2] : last;
}

/** Which of the businesses offered an answer picks: its @handle, its name, its area, or "the first/second". */
export function pickBusiness<T extends { handle: string; display_name: string; area: string }>(answer: string, options: T[]): T | null {
  const a = fold(answer);
  // "@trattoria_bx" is always clear; a bare "trattoria" only if it isn't also part of another one's name.
  const byAt = options.filter((o) => new RegExp(`@${o.handle.toLowerCase()}(?![a-z0-9_])`).test(a));
  if (byAt.length === 1) return byAt[0];
  const byHandle = options.filter((o) => new RegExp(`(^|[^a-z0-9_])${o.handle.toLowerCase()}(?![a-z0-9_])`).test(a)
    && !options.some((x) => x !== o && new RegExp(`\\b${o.handle.toLowerCase()}\\b`).test(fold(x.display_name))));
  if (byHandle.length === 1) return byHandle[0];
  const ordinal = ["first", "second", "third", "fourth", "fifth"].findIndex((w) => new RegExp(`\\b${w}\\b`).test(a));
  const number = a.trim().match(/^(\d)\b/);
  const index = ordinal >= 0 ? ordinal : number ? Number(number[1]) - 1 : -1;
  if (index >= 0 && options[index]) return options[index];
  const words = a.replace(/[^a-z0-9 ]+/g, " ").split(" ").filter((w) => w.length >= 3 && !["the", "one", "please", "that", "this"].includes(w));
  const matches = options.filter((o) => { const hay = fold(`${o.display_name} ${o.area}`); return words.some((w) => new RegExp(`\\b${w}`).test(hay)); });
  const narrowed = matches.filter((o) => { const hay = fold(`${o.display_name} ${o.area}`); return words.every((w) => !options.some((x) => x !== o && new RegExp(`\\b${w}`).test(fold(`${x.display_name} ${x.area}`))) || new RegExp(`\\b${w}`).test(hay)); });
  if (matches.length === 1) return matches[0];
  return narrowed.length === 1 ? narrowed[0] : null;
}
