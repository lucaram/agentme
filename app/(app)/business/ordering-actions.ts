"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminClient } from "@/lib/supabase/admin";
import { requireBusinessPermission } from "@/lib/business/access";
import { groupItems, type PriceRow } from "@/lib/business/offerings-shared";
import { OrderingInput, orderableReason, toMinor } from "@/lib/ordering/catalog";
import { businessStripe, onboardingLink, paymentsConfigured } from "@/lib/payments/stripe";
import { describeRetry, hit } from "@/lib/limits";

type Out = { error?: string };

async function requireBusiness() {
  const { user, agent } = await requireBusinessPermission("configure");
  if (agent.type !== "business") throw new Error("Not a business account");
  return { user, agent };
}

/** The currency the business prices in (most of its prices), for its order limits. */
async function currencyOf(agentId: string) {
  const { data } = await adminClient().from("business_prices").select("currency").eq("agent_id", agentId);
  const counts = new Map<string, number>();
  for (const r of data ?? []) counts.set(r.currency, (counts.get(r.currency) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "GBP";
}

/** "Take orders through your agent": on or off, pickup and delivery (areas, fee, hours), notice, limits, who may order. */
export async function saveOrderingAction(input: z.input<typeof OrderingInput>): Promise<Out> {
  const { agent } = await requireBusiness();
  const parsed = OrderingInput.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the details and try again." };
  const s = parsed.data;
  const db = adminClient();
  if (s.enabled) {
    const { count } = await db.from("business_prices").select("id", { count: "exact", head: true }).eq("agent_id", agent.id).eq("orderable", true);
    if (!count) return { error: "Choose at least one item customers can order first." };
    const open = (h: typeof s.hours) => Object.values(h).some((windows) => windows?.length);
    if (s.pickup && !open(s.hours)) return { error: "Add your pickup hours first." };
    if (s.delivery && !s.delivery_areas.length) return { error: "Add the postcode districts you deliver to first." };
    if (s.delivery && !open(s.delivery_hours)) return { error: "Add your delivery hours first." };
    // Every order is paid when it's placed: no payments, no orders.
    if (!(await businessStripe(agent.id))?.charges_enabled) return { error: "Connect Stripe first: every order is paid when it's placed." };
  }
  const currency = await currencyOf(agent.id);
  const { error } = await db.from("business_ordering").upsert({
    agent_id: agent.id, enabled: s.enabled, pickup: s.pickup, notice_minutes: s.notice_minutes,
    min_order: toMinor(s.min_order, currency), max_order: toMinor(s.max_order, currency), currency,
    hours: s.hours, contacts_only: s.contacts_only, updated_at: new Date().toISOString(),
    delivery: s.delivery, delivery_areas: s.delivery_areas, delivery_fee: toMinor(s.delivery_fee, currency), delivery_min_order: toMinor(s.delivery_min_order, currency),
    delivery_notice_minutes: s.delivery_notice_minutes, delivery_hours: s.delivery_hours,
  });
  if (error) return { error: "Couldn't save your ordering settings. Please try again." };
  revalidatePath("/business");
  return {};
}

/**
 * Which items customers can order. Only items that can be put in a basket (a fixed price for every
 * option, not hidden); the others are left as they are and counted.
 */
export async function setOrderableAction(groupIds: string[], orderable: boolean): Promise<Out & { skipped?: number }> {
  const { agent } = await requireBusiness();
  const ids = [...new Set(groupIds)].filter((id) => z.uuid().safeParse(id).success).slice(0, 500);
  if (!ids.length) return { error: "Nothing to change." };
  const db = adminClient();
  const { data } = await db.from("business_prices").select("*").eq("agent_id", agent.id).in("group_id", ids);
  const items = groupItems((data ?? []) as PriceRow[]);
  const allowed = orderable ? items.filter((i) => !orderableReason(i)).map((i) => i.group_id) : items.map((i) => i.group_id);
  if (allowed.length) {
    const { error } = await db.from("business_prices").update({ orderable }).eq("agent_id", agent.id).in("group_id", allowed);
    if (error) return { error: "Couldn't save that. Please try again." };
  }
  // Nothing left to order: ordering is switched off (a catalogue can't be empty).
  if (!orderable) {
    const { count } = await db.from("business_prices").select("id", { count: "exact", head: true }).eq("agent_id", agent.id).eq("orderable", true);
    if (!count) await db.from("business_ordering").update({ enabled: false, updated_at: new Date().toISOString() }).eq("agent_id", agent.id);
  }
  revalidatePath("/business");
  return { skipped: items.length - allowed.length };
}

/** Connect Stripe (or finish setting it up): the link to Stripe's own pages for this business. */
export async function connectStripeAction(): Promise<Out & { url?: string }> {
  const { agent } = await requireBusiness();
  if (!paymentsConfigured()) return { error: "Payments aren't available on this AGENTME yet." };
  const limit = await hit("stripeLinksPerAgent", agent.id);
  if (!limit.allowed) return { error: `Please wait ${describeRetry(limit.retryAfterSeconds)} and try again.` };
  try {
    return { url: await onboardingLink(agent.id, agent.display_name) };
  } catch (error) {
    console.error("stripe onboarding unavailable", error instanceof Error ? error.message : error);
    return { error: "Couldn't reach Stripe just now. Please try again." };
  }
}
