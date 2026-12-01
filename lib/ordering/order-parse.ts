/**
 * Reading an order from the owner's words against one business's menu: the model picks items by short
 * code (v1, v2…) and says what's unclear; code maps the codes back to catalogue variants and prices, so a
 * price or an item can never come from the model. Pure; unit-tested.
 */
import { z } from "zod";
import type { CartLine } from "@/lib/mandates/cart";
import type { UcpProduct } from "./catalog";

export const OrderParseSchema = z.object({
  is_order: z.boolean().describe("true when the owner wants to order items from this business (to pick up or have delivered); false for a question about it."),
  fulfilment: z.enum(["pickup", "delivery", ""]).describe("pickup (they'll collect it) or delivery (brought to them), as they said it most recently; empty if not said."),
  lines: z.array(z.object({ code: z.string().describe("The menu code (v1, v2…) of an item they want."), quantity: z.number().describe("How many (1 if not said).") })),
  unclear: z.array(z.object({ said: z.string().describe("What they said, e.g. 'a margherita'."), codes: z.array(z.string()).describe("The menu codes it could be (e.g. its sizes).") })).describe("Items that match more than one menu entry (a size or option not said)."),
  not_found: z.array(z.string()).describe("Things they asked for that aren't on the menu."),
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
export const menuText = (menu: MenuEntry[]) => menu.map((e) => `${e.code} | ${e.product.categories?.[0]?.value ? `${e.product.categories[0].value} › ` : ""}${e.label} | ${money(e.variant.price.amount, e.variant.price.currency)}`).join("\n");

const MAX_QUANTITY = 20;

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
  const unclear = parsed.unclear.map((u) => ({ said: u.said.trim().slice(0, 80), options: u.codes.map((c) => byCode.get(c.trim().toLowerCase())).filter((e): e is MenuEntry => Boolean(e)) })).filter((u) => u.options.length > 1);
  return { lines: [...lines.values()], unclear, notFound: parsed.not_found.map((s) => s.trim().slice(0, 80)).filter(Boolean) };
}

/** "Which margherita: 10-inch (£7.50) or 12-inch (£8.50)?" */
export const unclearQuestion = (u: { said: string; options: MenuEntry[] }) =>
  `Which ${u.said.replace(/^(a|an|the|some|\d+)\s+/i, "")}: ${u.options.map((o) => `${o.variant.title} (${money(o.variant.price.amount, o.variant.price.currency)})`).join(", ").replace(/, ([^,]*)$/, " or $1")}?`;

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
  const time = said.match(/\bat\s+(\d{1,2})[:.](\d{2})\b/);
  return { is_order: ordering && (lines.length > 0 || unclear.length > 0), fulfilment: ways.at(-1) ?? "", lines, unclear, not_found: [], time: time ? `${today}T${time[1].padStart(2, "0")}:${time[2]}` : "" };
}
