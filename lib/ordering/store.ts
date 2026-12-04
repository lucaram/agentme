import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { getAgentByHandle } from "@/lib/data/agents";
import { accountRestricted } from "@/lib/moderation/accounts";
import { env } from "@/lib/env";
import type { PriceRow } from "@/lib/business/offerings-shared";
import { DEFAULT_ORDERING, HoursSchema, catalogProducts, variantId, type OrderingSettings, type UcpProduct } from "./catalog";

/** A business's ordering settings (the defaults until it saves its own). */
export async function orderingOf(agentId: string): Promise<OrderingSettings> {
  const db = adminClient();
  const [{ data }, { data: agent }] = await Promise.all([
    db.from("business_ordering").select("*").eq("agent_id", agentId).maybeSingle(),
    db.from("agents").select("business_info").eq("id", agentId).maybeSingle(),
  ]);
  const hoursOf = (value: unknown) => { const parsed = HoursSchema.safeParse(value); return parsed.success ? parsed.data : {}; };
  // The opening hours (About): pickup follows them unless the business set different times.
  const opening = hoursOf((agent?.business_info as { opening_hours?: unknown } | null)?.opening_hours);
  if (!data) return { ...DEFAULT_ORDERING, opening_hours: opening, hours: opening, delivery_hours: opening };
  const ownPickup = hoursOf(data.hours), ownDelivery = hoursOf(data.delivery_hours);
  const pickupHours = data.pickup_same_as_opening ? opening : ownPickup;
  return {
    enabled: data.enabled, pickup: data.pickup, notice_minutes: data.notice_minutes, min_order: data.min_order, max_order: data.max_order, currency: data.currency, timezone: data.timezone, contacts_only: data.contacts_only,
    delivery: data.delivery, delivery_areas: data.delivery_areas ?? [], delivery_fee: data.delivery_fee, delivery_min_order: data.delivery_min_order, delivery_notice_minutes: data.delivery_notice_minutes,
    hours: pickupHours, delivery_hours: data.delivery_same_as_pickup ? pickupHours : ownDelivery,
    pickup_same_as_opening: data.pickup_same_as_opening, delivery_same_as_pickup: data.delivery_same_as_pickup, opening_hours: opening, own_pickup_hours: ownPickup, own_delivery_hours: ownDelivery,
    menu: data.menu === "some" ? "some" : "all",
    // A pause that has ended is no pause.
    paused_until: data.paused_until && Date.parse(data.paused_until) > Date.now() ? data.paused_until : null,
    // Busy for a while: over when the time's up.
    busy: data.busy_extra_minutes > 0 && data.busy_until && Date.parse(data.busy_until) > Date.now() ? { extra: data.busy_extra_minutes, until: data.busy_until } : null,
    slot_capacity: data.slot_capacity ?? null,
    courier_partner_id: data.courier_partner_id ?? null,
  };
}

export const ucpEndpoint = (handle: string) => `${env.appUrl.replace(/\/$/, "")}/api/ucp/${handle}`;
export const ucpProfileUrl = (handle: string) => `${ucpEndpoint(handle)}/.well-known/ucp`;
export const agentCardUrl = (handle: string) => `${env.appUrl.replace(/\/$/, "")}/api/a2a/${handle}/.well-known/agent-card.json`;

/**
 * The public catalogue of a business that takes orders through its agent: null when there's no such
 * business, it doesn't take orders, or its account is restricted.
 */
export async function publicCatalog(handle: string): Promise<{ agentId: string; handle: string; settings: OrderingSettings; products: UcpProduct[]; soldOut: { titles: string[]; variants: string[] } } | null> {
  const agent = await getAgentByHandle(handle.toLowerCase());
  if (!agent || agent.type !== "business" || (await accountRestricted(agent.owner_id))) return null;
  const settings = await orderingOf(agent.id);
  if (!settings.enabled) return null;
  // Everything on the menu that can be ordered (new items too), or only the items the business chose.
  const query = adminClient().from("business_prices").select("*").eq("agent_id", agent.id);
  const { data } = settings.menu === "some" ? await query.eq("orderable", true) : await query;
  const all = ((data ?? []) as PriceRow[]).map((row) => (settings.menu === "all" ? { ...row, orderable: true } : row));
  // Sold out today: not offered, but remembered (so a customer's agent can say why).
  const now = Date.now();
  const soldOut = all.filter((row) => row.sold_out_until && Date.parse(row.sold_out_until) > now);
  const rows = all.filter((row) => !soldOut.includes(row));
  return {
    agentId: agent.id, handle: agent.handle, settings, products: catalogProducts(rows, `${env.appUrl.replace(/\/$/, "")}/u/${agent.handle}`),
    soldOut: { titles: [...new Set(soldOut.map((row) => row.item))], variants: soldOut.map((row) => variantId(row.id)) },
  };
}
