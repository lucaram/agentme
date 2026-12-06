"use server";

import { canPartner } from "@/lib/ordering/partners";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminClient } from "@/lib/supabase/admin";
import { requireBusinessPermission } from "@/lib/business/access";
import { businessAllows } from "@/lib/business/permissions";
import { groupItems, type PriceRow } from "@/lib/business/offerings-shared";
import { OrderingInput, orderableReason, toMinor } from "@/lib/ordering/catalog";
import { businessStripe, onboardingLink, paymentsConfigured } from "@/lib/payments/stripe";
import { orderingOf } from "@/lib/ordering/store";
import { disconnectStripe } from "@/lib/payments/disconnect";
import { addressPostcode } from "@/lib/ordering/delivery";
import { nearbyDistricts } from "@/lib/ordering/nearby";
import { publicBusinessDetails } from "@/lib/business/details";
import { needsFaceId } from "@/lib/signin/face-id";
import { describeRetry, hit } from "@/lib/limits";

type Out = { error?: string };

async function requireBusiness() {
  const { user, agent } = await requireBusinessPermission("configure");
  if (agent.type !== "business") throw new Error("Not a business account");
  return { user, agent };
}

/**
 * Connecting and disconnecting Stripe: the Owner only. The account is where the business's money goes,
 * and Stripe's sign-up asks for one person's identity and bank details.
 */
async function requireOwner(): Promise<{ agent: Awaited<ReturnType<typeof requireBusiness>>["agent"] } | { error: string }> {
  const { user, agent } = await requireBusiness();
  return businessAllows(user.businessRole, "ownership") ? { agent } : { error: "Only the Owner can connect or disconnect Stripe." };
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
    // Something to order: everything on the menu that can be ordered, or the items chosen.
    const { data: rows } = await db.from("business_prices").select("*").eq("agent_id", agent.id);
    const items = groupItems((rows ?? []) as PriceRow[]).filter((item) => !orderableReason(item));
    const chosen = new Set(((rows ?? []) as PriceRow[]).filter((r) => r.orderable).map((r) => r.group_id));
    if (!(s.menu === "all" ? items.length : items.filter((item) => chosen.has(item.group_id)).length)) return { error: s.menu === "all" ? "Nothing in your Prices can be ordered yet: give items a fixed price first." : "Choose at least one item customers can order first." };
    // Pickup follows the opening hours (About) unless set differently; delivery follows pickup unless set differently.
    const open = (h: typeof s.hours) => Object.values(h).some((windows) => windows?.length);
    const opening = (await orderingOf(agent.id)).opening_hours;
    const pickupHours = s.pickup_same_as_opening ? opening : s.hours;
    const deliveryHours = s.delivery_same_as_pickup ? pickupHours : s.delivery_hours;
    if (s.pickup && !open(pickupHours)) return { error: s.pickup_same_as_opening ? "Add your opening hours in About first, or set different pickup hours." : "Add your pickup hours first." };
    if (s.delivery && !s.delivery_areas.length) return { error: "Add the postcode districts you deliver to first." };
    if (s.delivery && !open(deliveryHours)) return { error: s.delivery_same_as_pickup ? "Add your opening hours in About first, or set different delivery hours." : "Add your delivery hours first." };
    // Every order is paid when it's placed: no payments, no orders.
    if (!(await businessStripe(agent.id))?.charges_enabled) return { error: "Connect Stripe first: every order is paid when it's placed." };
  }
  // A courier partner must be one of the business's own business contacts.
  if (s.courier_partner_id && !(await canPartner(agent.id, s.courier_partner_id))) return { error: "Your courier partner must be one of your business contacts." };
  const currency = await currencyOf(agent.id);
  const { error } = await db.from("business_ordering").upsert({
    agent_id: agent.id, enabled: s.enabled, pickup: s.pickup, notice_minutes: s.notice_minutes,
    min_order: toMinor(s.min_order, currency), max_order: toMinor(s.max_order, currency), currency,
    hours: s.hours, contacts_only: s.contacts_only, updated_at: new Date().toISOString(),
    delivery: s.delivery, delivery_areas: s.delivery_areas, delivery_fee: toMinor(s.delivery_fee, currency), delivery_min_order: toMinor(s.delivery_min_order, currency),
    delivery_notice_minutes: s.delivery_notice_minutes, delivery_hours: s.delivery_hours,
    pickup_same_as_opening: s.pickup_same_as_opening, delivery_same_as_pickup: s.delivery_same_as_pickup, menu: s.menu,
    slot_capacity: s.slot_capacity,
    courier_partner_id: s.delivery ? s.courier_partner_id : null,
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

/**
 * "Everything in your Prices" or "Only the items I choose", saved straight away (the items are chosen in
 * Prices). Choosing for the first time starts with everything that can be ordered ticked, so the
 * business only unticks what it doesn't sell, and an open shop never ends up with nothing to order.
 */
export async function setMenuAction(menu: "all" | "some"): Promise<Out> {
  const { agent } = await requireBusiness();
  if (menu !== "all" && menu !== "some") return { error: "Choose what customers can order." };
  const db = adminClient();
  if (menu === "some") {
    const { data: rows } = await db.from("business_prices").select("*").eq("agent_id", agent.id);
    const all = (rows ?? []) as PriceRow[];
    if (!all.some((r) => r.orderable)) {
      const ids = groupItems(all).filter((item) => !orderableReason(item)).map((item) => item.group_id);
      if (ids.length) {
        const { error } = await db.from("business_prices").update({ orderable: true }).eq("agent_id", agent.id).in("group_id", ids);
        if (error) return { error: "Couldn't save that. Please try again." };
      }
    }
  }
  const { error } = await db.from("business_ordering").upsert({ agent_id: agent.id, menu, updated_at: new Date().toISOString() }, { onConflict: "agent_id" });
  if (error) return { error: "Couldn't save that. Please try again." };
  revalidatePath("/business");
  return {};
}

/** Connect Stripe (or finish setting it up): the link to Stripe's own pages for this business. */
export async function connectStripeAction(): Promise<Out & { url?: string }> {
  const owner = await requireOwner();
  if ("error" in owner) return owner;
  // Where the business's money goes: Face ID first.
  const need = await needsFaceId();
  if (need) return need;
  const { agent } = owner;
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

/** "Suggest districts near you" (Delivery): postcode districts around the business's address. */
export async function suggestDistrictsAction(): Promise<{ districts?: string[]; error?: string }> {
  const { agent } = await requireBusiness();
  const { data: site } = await adminClient().from("business_sites").select("live_at, learned, hidden").eq("agent_id", agent.id).maybeSingle();
  const { address } = publicBusinessDetails(agent.business_info, site ? { ...site, hidden: (site.hidden ?? []) as string[] } : null);
  const { district } = addressPostcode(address ?? "");
  if (!district) return { error: "Add your address with its postcode in About first." };
  const districts = await nearbyDistricts(district);
  return districts?.length ? { districts } : { error: "Couldn't find districts near you just now. Type them in instead." };
}

/** "Disconnect Stripe": the agent stops taking orders (not while an order still needs the account). */
export async function disconnectStripeAction(): Promise<Out> {
  const owner = await requireOwner();
  if ("error" in owner) return owner;
  const need = await needsFaceId();
  if (need) return need;
  const { agent } = owner;
  const result = await disconnectStripe(agent.id, "business");
  revalidatePath("/business");
  return result;
}
