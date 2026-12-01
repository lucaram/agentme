import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { getAgentByHandle } from "@/lib/data/agents";
import { accountRestricted } from "@/lib/moderation/accounts";
import { env } from "@/lib/env";
import type { PriceRow } from "@/lib/business/offerings-shared";
import { DEFAULT_ORDERING, HoursSchema, catalogProducts, type OrderingSettings, type UcpProduct } from "./catalog";

/** A business's ordering settings (the defaults until it saves its own). */
export async function orderingOf(agentId: string): Promise<OrderingSettings> {
  const { data } = await adminClient().from("business_ordering").select("*").eq("agent_id", agentId).maybeSingle();
  if (!data) return DEFAULT_ORDERING;
  const hours = HoursSchema.safeParse(data.hours);
  const deliveryHours = HoursSchema.safeParse(data.delivery_hours);
  return {
    enabled: data.enabled, pickup: data.pickup, notice_minutes: data.notice_minutes, min_order: data.min_order, max_order: data.max_order, currency: data.currency, timezone: data.timezone, hours: hours.success ? hours.data : {}, contacts_only: data.contacts_only,
    delivery: data.delivery, delivery_areas: data.delivery_areas ?? [], delivery_fee: data.delivery_fee, delivery_min_order: data.delivery_min_order, delivery_notice_minutes: data.delivery_notice_minutes, delivery_hours: deliveryHours.success ? deliveryHours.data : {},
  };
}

export const ucpEndpoint = (handle: string) => `${env.appUrl.replace(/\/$/, "")}/api/ucp/${handle}`;
export const ucpProfileUrl = (handle: string) => `${ucpEndpoint(handle)}/.well-known/ucp`;
export const agentCardUrl = (handle: string) => `${env.appUrl.replace(/\/$/, "")}/api/a2a/${handle}/.well-known/agent-card.json`;

/**
 * The public catalogue of a business that takes orders through its agent: null when there's no such
 * business, it doesn't take orders, or its account is restricted.
 */
export async function publicCatalog(handle: string): Promise<{ agentId: string; handle: string; settings: OrderingSettings; products: UcpProduct[] } | null> {
  const agent = await getAgentByHandle(handle.toLowerCase());
  if (!agent || agent.type !== "business" || (await accountRestricted(agent.owner_id))) return null;
  const settings = await orderingOf(agent.id);
  if (!settings.enabled) return null;
  const { data } = await adminClient().from("business_prices").select("*").eq("agent_id", agent.id).eq("orderable", true);
  return { agentId: agent.id, handle: agent.handle, settings, products: catalogProducts((data ?? []) as PriceRow[], `${env.appUrl.replace(/\/$/, "")}/u/${agent.handle}`) };
}
