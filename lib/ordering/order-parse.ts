/**
 * Reading an order from the owner's words against one business's menu: the model picks items by short
 * code (v1, v2…) and says what's unclear; code maps the codes back to catalogue variants and prices, so a
 * price or an item can never come from the model. Pure; unit-tested.
 */
import { z } from "zod";
import type { CartLine } from "@/lib/mandates/cart";
import type { UcpProduct } from "./catalog";
import { normalise, searchMenu, wanted } from "./menu-search";

export const OrderParseSchema = z.object({
  is_order: z.boolean().describe("true when the owner wants to order items from this business (to pick up or have delivered); false for a question about it."),
  fulfilment: z.enum(["pickup", "delivery", ""]).describe("pickup (they'll collect it) or delivery (brought to them), as they said it most recently; empty if not said."),
  lines: z.array(z.object({ code: z.string().describe("The menu code (v1, v2…) of an item they want."), quantity: z.number().describe("How many (1 if not said).") })),
  unclear: z.array(z.object({ said: z.string().describe("What they said, e.g. 'chicken', 'a curry', 'a margherita'."), codes: z.array(z.string()).describe("Every menu code it could be, best match first (at most 12).") }))
    .describe("Anything they asked for that could be more than one menu item: a size or option not said, a kind ('a curry', 'something vegetarian'), or a broad or partial name ('chicken', 'tandoori chicken', 'naan'). Leave it out of lines."),
  not_found: z.array(z.string()).describe("Only things with nothing similar on the menu at all (e.g. a t-shirt at a restaurant). If anything on the menu could be what they mean, it goes in unclear (or lines), never here."),
  time: z.string().describe("When they want it (to pick up, or delivered) as YYYY-MM-DDTHH:MM in the business's local time, worked out from today's date; empty if not said."),
});
export type OrderParse = z.infer<typeof OrderParseSchema>;

export type MenuEntry = { code: string; product: UcpProduct; variant: UcpProduct["variants"][number]; label: string };

/** The menu with short codes, as the model sees it: "v3 | Pizza › Margherita (12-inch) | £8.50". */
export function menuEntries(products: UcpProduct[]): MenuEntry[] {
  return products.flatMap((product) => product.variants.map((variant) => ({ product, variant })))
    .map(({ product, variant }, i) => ({ code: `v${i + 1}`, product, variant, label: `${product.title}${product.variants.length > 1 || variant.options?.length ? ` (${variant.title})` : ""}` }));
}
const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);
/** A short description, when it says more than the name (so "lamb with potatoes" can find Railway Lamb Curry). */
const blurb = (e: MenuEntry) => { const d = e.product.description?.plain?.trim() ?? ""; return d && d !== e.product.title ? ` | ${d.length > 70 ? `${d.slice(0, 67)}…` : d}` : ""; };
export const menuText = (menu: MenuEntry[]) => menu.map((e) => `${e.code} | ${e.product.categories?.[0]?.value ? `${e.product.categories[0].value} › ` : ""}${e.label} | ${money(e.variant.price.amount, e.variant.price.currency)}${blurb(e)}`).join("\n");

const MAX_QUANTITY = 20;
/** "2 tandoori chicken" → 2; otherwise 1. */
export const quantityIn = (said: string) => Math.min(MAX_QUANTITY, Math.max(1, Number(said.trim().match(/^(\d{1,2})\b/)?.[1] ?? 1)));

/** The model's answer, held to the menu: cart lines (merged, 1–20 each), and what to ask about. */
export function resolveOrder(parsed: OrderParse, menu: MenuEntry[]): { lines: CartLine[]; unclear: { said: string; options: MenuEntry[] }[]; notFound: string[] } {
  const byCode = new Map(menu.map((e) => [e.code.toLowerCase(), e]));
  const lines = new Map<string, CartLine>();
  for (const l of parsed.lines) {
    const entry = byCode.get(l.code.trim().toLowerCase());
    if (!entry) continue;
    const quantity = Math.min(MAX_QUANTITY, Math.max(1, Math.round(Number(l.quantity) || 1)));
    const existing = lines.get(entry.variant.id);
    if (existing) existing.quantity = Math.min(MAX_QUANTITY, existing.quantity + quantity);
    else lines.set(entry.variant.id, { product_id: entry.product.id, variant_id: entry.variant.id, title: entry.label, quantity, unit_amount: entry.variant.price.amount });
  }
  const add = (entry: MenuEntry, quantity: number) => {
    const existing = lines.get(entry.variant.id);
    if (existing) existing.quantity = Math.min(MAX_QUANTITY, existing.quantity + quantity);
    else lines.set(entry.variant.id, { product_id: entry.product.id, variant_id: entry.variant.id, title: entry.label, quantity, unit_amount: entry.variant.price.amount });
  };
  const unclear: { said: string; options: MenuEntry[] }[] = [];
  for (const u of parsed.unclear) {
    const options = [...new Set(u.codes.map((c) => byCode.get(c.trim().toLowerCase())).filter((e): e is MenuEntry => Boolean(e)))].slice(0, 12);
    // Only one thing it could be: that's the item.
    if (options.length === 1) add(options[0], quantityIn(u.said));
    else if (options.length > 1) unclear.push({ said: u.said.trim().slice(0, 80), options });
  }
  return { lines: [...lines.values()], unclear, notFound: parsed.not_found.map((s) => s.trim().slice(0, 80)).filter(Boolean) };
}

/**
 * One question back about what they meant. Options of one item: "Which margherita: 10-inch (£7.50) or
 * 12-inch (£8.50)?". Different items: "Which chicken would you like? @trattoria has:" and the list (up to 8).
 */
export function unclearQuestion(u: { said: string; options: MenuEntry[] }, handle = "") {
  const said = u.said.replace(/^(a|an|the|some|\d+)\s+/i, "").trim();
  const price = (o: MenuEntry) => money(o.variant.price.amount, o.variant.price.currency);
  if (new Set(u.options.map((o) => o.product.id)).size === 1) return `Which ${said}: ${u.options.map((o) => `${o.variant.title} (${price(o)})`).join(", ").replace(/, ([^,]*)$/, " or $1")}?`;
  const shown = u.options.slice(0, 8);
  const more = u.options.length - shown.length;
  const list = `${shown.map((o) => `- ${o.label} · ${price(o)}`).join("\n")}${more > 0 ? `\n…and ${more} more.` : ""}`;
  // "something vegetarian" → "Here's what's vegetarian at @x"; "chicken" → "Which chicken would you like?"
  const kind = said.match(/^(?:something|anything)\s+(.+)$/i)?.[1];
  if (kind) return `Here's what's ${kind}${handle ? ` at @${handle}` : ""}:\n${list}\nWhich would you like?`;
  return `Which ${said} would you like?${handle ? ` @${handle} has:` : ""}\n${list}\nTell me which, or describe it.`;
}

/**
 * The test stand-in for reading an order: "2 margherita 12-inch and a tiramisu … delivered at 19:00". Matches menu
 * names (and options) by words; an item with several options and none said is unclear.
 */
export function mockOrderParse(text: string, menu: MenuEntry[], today: string): OrderParse {
  const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
  const said = norm(text);
  const ordering = /\b(order|get me|i('ll| will) have|i want|i'd like|for pickup|to collect|deliver)\b/.test(said);
  // The way they said last wins ("…for delivery" then "pick it up instead").
  const ways = [...said.matchAll(/\b(deliver(?:y|ed)?|pick ?(?:it )?up|pickup|collect)\b/g)].map((m) => (m[1].startsWith("deliver") ? "delivery" : "pickup") as "pickup" | "delivery");
  const lines: OrderParse["lines"] = [];
  const unclear: OrderParse["unclear"] = [];
  for (const title of [...new Set(menu.map((e) => e.product.title))]) {
    const name = norm(title);
    const at = said.indexOf(name.replace(/s$/, ""));
    if (at < 0) continue;
    const before = said.slice(Math.max(0, at - 4), at);
    const quantity = Number(before.match(/(\d+)\s*$/)?.[1] ?? 1);
    const entries = menu.filter((e) => e.product.title === title);
    const option = entries.find((e) => e.variant.options?.length && said.includes(norm(e.variant.title)));
    if (entries.length > 1 && !option) unclear.push({ said: title, codes: entries.map((e) => e.code) });
    else lines.push({ code: (option ?? entries[0]).code, quantity });
  }
  // The time said last wins ("at 12:05" then "at 13:30").
  const time = [...said.matchAll(/\bat\s+(\d{1,2})[:.](\d{2})\b/g)].at(-1);
  const notFound: string[] = [];
  if (ordering && !lines.length && !unclear.length) {
    // What they asked for: the request's thing ("…order chicken from @x") and every answer after it.
    const asked = text.split("\n").map((line) => line.replace(/@\S+/g, " ").replace(/\bat\s+\d{1,2}[:.]\d{2}\b/gi, " ").replace(/^.*\b(order|get me|have|want|like)\b/i, "").replace(/\b(from|for (pickup|delivery))\b.*$/i, "").trim()).filter(Boolean);
    for (const phrase of [...asked].reverse()) {
      const hits = searchMenu(phrase, menu.map((e) => ({ ...e, title: e.label, category: e.product.categories?.[0]?.value, description: e.product.description?.plain })));
      if (hits.length === 1) { lines.push({ code: hits[0].item.code, quantity: quantityIn(phrase) }); break; }
      if (hits.length > 1) { unclear.push({ said: phrase, codes: hits.map((h) => h.item.code) }); break; }
    }
    if (!lines.length && !unclear.length && asked[0]) notFound.push(asked[0]);
  }
  return { is_order: ordering && (lines.length > 0 || unclear.length > 0 || notFound.length > 0), fulfilment: ways.at(-1) ?? "", lines, unclear, not_found: notFound, time: time ? `${today}T${time[1].padStart(2, "0")}:${time[2]}` : "" };
}

/**
 * Which of the offered items an answer means: one whose name is the answer (with or without what was
 * asked about: "garlic" for naans is "Garlic Naan"), else the ones the answer's words find (several: ask
 * again, with just those). Nothing found: the model's reading stands.
 */
export function pickFromOptions(answer: string, said: string, offered: MenuEntry[]): MenuEntry[] {
  // A size or option said as it's written ("12-inch", "large"): the one option it is.
  const ans = normalise(answer);
  const byOption = offered.filter((e) => { const v = normalise(e.variant.title); return v && v !== normalise(e.product.title) && ans.includes(v); });
  if (byOption.length === 1) return byOption;
  const thing = wanted(said);
  const own = wanted(answer).filter((w) => !["one", "that", "this"].includes(w));
  if (!own.length) return [];
  const full = (e: MenuEntry) => wanted(e.label).join(" ");
  const exact = offered.filter((e) => full(e) === own.join(" ") || full(e) === [...own, ...thing].join(" ") || full(e) === [...own, ...thing.map((w) => w.replace(/s$/, ""))].join(" "));
  if (exact.length === 1) return exact;
  const found = searchMenu(own.join(" "), offered.map((e) => ({ entry: e, title: e.label, category: e.product.categories?.[0]?.value ?? null, description: e.product.description?.plain ?? null })), 50).map((h) => h.item.entry);
  return found;
}

/** How many they asked for of the thing a question is about: "2 naans" in "I'd like 2 naans and…" → 2. */
export function quantityFor(said: string, text: string): number {
  const own = quantityIn(said);
  if (own > 1) return own;
  const first = wanted(said)[0];
  if (!first) return 1;
  const m = normalise(text).match(new RegExp(`\\b(\\d{1,2})\\s+(?:x\\s+)?(?:[a-z]+\\s+){0,2}${first}`));
  return m ? Math.min(20, Math.max(1, Number(m[1]))) : 1;
}
