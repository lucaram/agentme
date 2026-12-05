/**
 * Orders through your agent (phase 1, part 1): a business's ordering settings, which of its products
 * can be ordered, and its catalogue in the Universal Commerce Protocol's shape (UCP 2026-08-25:
 * products with variants, prices in minor units). Pure: no server code. Unit-tested.
 */
import { z } from "zod";
import { groupItems, type Item, type PriceRow } from "@/lib/business/offerings-shared";

export const UCP_VERSION = "2026-08-25";
const SPEC = `https://ucp.dev/${UCP_VERSION}`;

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Pickup hours: up to two windows a day ("12:00"–"15:00", "18:00"–"23:00"); a missing day is closed. */
export const HoursSchema = z.partialRecord(z.enum(DAYS), z.array(z.tuple([z.string().regex(TIME), z.string().regex(TIME)]).refine(([a, b]) => a < b, "Closing time must be after opening time.")).max(2));
export type Hours = z.infer<typeof HoursSchema>;

export type OrderingSettings = {
  enabled: boolean; pickup: boolean; notice_minutes: number; min_order: number; max_order: number;
  currency: string; timezone: string; hours: Hours; contacts_only: boolean;
  /** Delivery by the business's own staff, to these postcode districts (money in minor units). */
  delivery: boolean; delivery_areas: string[]; delivery_fee: number; delivery_min_order: number; delivery_notice_minutes: number; delivery_hours: Hours;
  /**
   * `hours` and `delivery_hours` above are the times that apply: pickup follows the opening hours (About)
   * unless the business set different times, and delivery follows pickup unless it set its own.
   */
  pickup_same_as_opening: boolean; delivery_same_as_pickup: boolean; opening_hours: Hours; own_pickup_hours: Hours; own_delivery_hours: Hours;
  /** Everything on the menu can be ordered ("all"), or only the items chosen ("some"). */
  menu: "all" | "some";
  /** New orders paused until this moment (null when taking them). */
  paused_until: string | null;
  /** Busy: new orders take `extra` minutes longer until `until` (null when not busy). */
  busy: { extra: number; until: string } | null;
  /** At most this many orders in any 15-minute window (null: no limit). */
  slot_capacity: number | null;
  /** A local courier on AGENTME that delivers for this business (a business contact; null: none). */
  courier_partner_id: string | null;
};
export const DEFAULT_ORDERING: OrderingSettings = {
  enabled: false, pickup: true, notice_minutes: 20, min_order: 0, max_order: 10000, currency: "GBP", timezone: "Europe/London", hours: {}, contacts_only: false,
  delivery: false, delivery_areas: [], delivery_fee: 0, delivery_min_order: 0, delivery_notice_minutes: 45, delivery_hours: {},
  pickup_same_as_opening: true, delivery_same_as_pickup: true, opening_hours: {}, own_pickup_hours: {}, own_delivery_hours: {}, menu: "all", paused_until: null, busy: null, slot_capacity: null, courier_partner_id: null,
};

/** A UK postcode district ("SW1A", "E1", "M60"): the first half of a postcode. */
export const DISTRICT = /^[A-Z]{1,2}\d[A-Z\d]?$/;
/** "sw1a, SW1V e1" → ["SW1A", "SW1V", "E1"], and what isn't a district. */
export function parseAreas(text: string): { areas: string[]; invalid: string[] } {
  const words = text.toUpperCase().split(/[\s,;]+/).map((w) => w.trim()).filter(Boolean);
  return { areas: [...new Set(words.filter((w) => DISTRICT.test(w)))], invalid: words.filter((w) => !DISTRICT.test(w)) };
}

/** What the business's form sends (money in pounds, as typed). */
export const OrderingInput = z.object({
  enabled: z.boolean(),
  pickup: z.boolean(),
  notice_minutes: z.number().int().min(5).max(240),
  min_order: z.number().min(0).max(10000),
  max_order: z.number().min(1).max(10000),
  hours: HoursSchema,
  contacts_only: z.boolean(),
  delivery: z.boolean(),
  delivery_areas: z.array(z.string().regex(DISTRICT, "Use postcode districts, like SW1A or E1.")).max(200),
  delivery_fee: z.number().min(0).max(1000),
  delivery_min_order: z.number().min(0).max(10000),
  delivery_notice_minutes: z.number().int().min(10).max(240),
  delivery_hours: HoursSchema,
  pickup_same_as_opening: z.boolean(),
  delivery_same_as_pickup: z.boolean(),
  menu: z.enum(["all", "some"]),
  slot_capacity: z.number().int().min(1).max(50).nullable().default(null),
  courier_partner_id: z.uuid().nullable().default(null),
})
  .refine((s) => s.min_order <= s.max_order, { message: "The minimum order can't be more than the most an order can be." })
  .refine((s) => s.pickup || s.delivery, { message: "Offer pickup, delivery or both." });

/** Digits after the point in a currency (2 for GBP, 0 for JPY). */
export const exponent = (currency: string) => {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
};
/** £8.50 → 850 (UCP amounts are whole minor units). */
export const toMinor = (amount: number, currency: string) => Math.round(amount * 10 ** exponent(currency));
export const fromMinor = (amount: number, currency: string) => amount / 10 ** exponent(currency);

/**
 * Can this item be ordered? Only at a fixed price, with every option priced ("from £30", per hour,
 * "price on request" can't be put in a basket), and not hidden.
 */
export function orderableReason(item: Item): string | null {
  if (item.hidden) return "hidden";
  if (item.price_type !== "fixed") return "no fixed price";
  const shown = item.options.filter((o) => !o.hidden);
  if (!shown.length) return "hidden";
  if (shown.some((o) => o.price === null || o.price <= 0)) return "an option has no price";
  return null;
}

/** Why each reason stops an order, in one line (shown on hover). */
export const ORDER_REASON_WHY: Record<string, string> = {
  hidden: "Hidden items aren't offered to customers.",
  "no fixed price": "Customers pay when they order, so the price must be exact.",
  "an option has no price": "Every size or option needs a price.",
};

export const productId = (groupId: string) => `gid://agentme/Product/${groupId}`;
export const variantId = (rowId: string) => `gid://agentme/ProductVariant/${rowId}`;
const idOf = (gid: string) => gid.match(/^gid:\/\/agentme\/(Product|ProductVariant)\/([0-9a-f-]{36})$/i);

type Price = { amount: number; currency: string };
export type UcpVariant = {
  id: string; title: string; description: { plain: string }; price: Price;
  availability: { available: boolean; status: "in_stock" }; options?: { name: string; label: string }[]; tags?: string[];
  inputs?: { id: string; match: "exact" | "featured" }[];
};
export type UcpProduct = {
  id: string; title: string; description: { plain: string }; url: string; categories?: { value: string }[];
  price_range: { min: Price; max: Price }; options?: { name: string; values: { label: string }[] }[]; variants: UcpVariant[]; tags?: string[];
};

/**
 * The public catalogue: items the business marked orderable, that can be ordered, and that anyone may
 * see (customers-only prices stay out of the public catalogue).
 */
export function catalogProducts(rows: PriceRow[], pageUrl: string): UcpProduct[] {
  const orderable = new Set(rows.filter((r) => r.orderable).map((r) => r.group_id));
  const items = groupItems(rows.filter((r) => orderable.has(r.group_id) && r.visibility === "public"));
  return items.filter((item) => !orderableReason(item)).map((item) => {
    const currency = item.currency;
    const description = { plain: item.description?.trim() || item.item };
    const shown = item.options.filter((o) => !o.hidden);
    const variants: UcpVariant[] = shown.map((o) => ({
      id: variantId(o.id),
      title: o.label ?? item.item,
      description,
      price: { amount: toMinor(o.price!, currency), currency },
      availability: { available: true, status: "in_stock" },
      ...(o.label ? { options: [{ name: "Option", label: o.label }] } : {}),
      ...(item.tags.length ? { tags: item.tags } : {}),
    }));
    const amounts = variants.map((v) => v.price.amount);
    return {
      id: productId(item.group_id),
      title: item.item,
      description,
      url: pageUrl,
      ...(item.category ? { categories: [{ value: item.category }] } : {}),
      price_range: { min: { amount: Math.min(...amounts), currency }, max: { amount: Math.max(...amounts), currency } },
      ...(shown.some((o) => o.label) ? { options: [{ name: "Option", values: shown.filter((o) => o.label).map((o) => ({ label: o.label! })) }] } : {}),
      variants,
      ...(item.tags.length ? { tags: item.tags } : {}),
    };
  });
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

export type SearchRequest = { query?: string; filters?: { categories?: string[]; price?: { min?: number; max?: number } }; pagination?: { cursor?: string; limit?: number } };

/** UCP catalog search: words in the name, category, description or tags; categories; a price range (minor units). */
export function searchCatalog(products: UcpProduct[], req: SearchRequest): { products: UcpProduct[]; pagination: { cursor?: string; has_next_page: boolean; total_count: number } } {
  const words = norm(req.query ?? "").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  const categories = (req.filters?.categories ?? []).map(norm);
  const { min, max } = req.filters?.price ?? {};
  const found = products.filter((p) => {
    const text = norm([p.title, p.description.plain, ...(p.categories ?? []).map((c) => c.value), ...(p.tags ?? [])].join(" "));
    if (words.length && !words.every((w) => text.includes(w))) return false;
    if (categories.length && !(p.categories ?? []).some((c) => categories.includes(norm(c.value)))) return false;
    if (typeof min === "number" && p.price_range.max.amount < min) return false;
    if (typeof max === "number" && p.price_range.min.amount > max) return false;
    return true;
  });
  const limit = Math.min(50, Math.max(1, Math.round(req.pagination?.limit ?? 10)));
  const start = Math.max(0, Number(req.pagination?.cursor ? Buffer.from(req.pagination.cursor, "base64url").toString() : 0) || 0);
  const page = found.slice(start, start + limit);
  const next = start + limit < found.length;
  return { products: page, pagination: { ...(next ? { cursor: Buffer.from(String(start + limit)).toString("base64url") } : {}), has_next_page: next, total_count: found.length } };
}

export const MAX_LOOKUP = 50;

/**
 * UCP catalog lookup: products by product or variant id. A variant id returns that variant ("exact");
 * a product id returns its featured (first) variant ("featured"). Unknown ids are reported, not errors.
 */
export function lookupCatalog(products: UcpProduct[], ids: string[]): { products: UcpProduct[]; missing: string[] } {
  const out = new Map<string, UcpProduct>();
  const missing: string[] = [];
  for (const id of ids) {
    const match = idOf(id);
    const product = match && products.find((p) => (match[1] === "Product" ? p.id === id : p.variants.some((v) => v.id === id)));
    if (!product) {
      missing.push(id);
      continue;
    }
    const variant = match![1] === "Product" ? product.variants[0] : product.variants.find((v) => v.id === id)!;
    const entry = out.get(product.id) ?? { ...product, variants: [] };
    const existing = entry.variants.find((v) => v.id === variant.id);
    const input = { id, match: match![1] === "Product" ? ("featured" as const) : ("exact" as const) };
    if (existing) existing.inputs = [...(existing.inputs ?? []), input];
    else entry.variants.push({ ...variant, inputs: [input] });
    out.set(product.id, entry);
  }
  return { products: [...out.values()], missing };
}

/** The business's UCP profile (/.well-known/ucp): the shopping service over REST and A2A, and the catalogue. */
export function ucpProfile(endpoint: string, agentCardUrl: string) {
  const capability = (path: string, schema: string) => ({ version: UCP_VERSION, spec: `${SPEC}/specification/shopping/catalog/${path}`, schema: `${SPEC}/schemas/shopping/${schema}.json` });
  return {
    ucp: {
      version: UCP_VERSION,
      services: {
        "dev.ucp.shopping": [
          { version: UCP_VERSION, spec: `${SPEC}/specification/overview`, transport: "rest", schema: `${SPEC}/services/shopping/rest.openapi.json`, endpoint },
          { version: UCP_VERSION, spec: `${SPEC}/specification/overview`, transport: "a2a", endpoint: agentCardUrl },
        ],
      },
      capabilities: {
        "dev.ucp.shopping.catalog.search": [capability("search", "catalog_search")],
        "dev.ucp.shopping.catalog.lookup": [capability("lookup", "catalog_lookup")],
      },
      payment_handlers: {},
    },
  };
}

/** The UCP extension an AGENTME business's A2A Agent Card declares while it takes orders. */
export const ucpAgentExtension = (profileUrl: string) => ({
  uri: `${SPEC}/specification/reference`,
  description: "Takes orders through the Universal Commerce Protocol (catalogue now; checkout with signed approval and payment next).",
  required: false,
  params: { profile: profileUrl, capabilities: { "dev.ucp.shopping.catalog.search": [UCP_VERSION], "dev.ucp.shopping.catalog.lookup": [UCP_VERSION] } },
});

/** Every UCP response carries the protocol's metadata. */
export const ucpMeta = () => ({ version: UCP_VERSION, status: "success" as const });
