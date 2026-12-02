import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { HoursSchema } from "@/lib/ordering/catalog";
import { orderingOf } from "@/lib/ordering/store";
import { itemKey, learnedOf } from "./learn";
import { findConflicts, type Conflict } from "./readiness";

/** Where this business's own sources disagree (its published website, its About details, its order times). */
export async function conflictsFor(agentId: string): Promise<Conflict[]> {
  const db = adminClient();
  const [{ data: agent }, { data: site }, ordering] = await Promise.all([
    db.from("agents").select("business_info").eq("id", agentId).single(),
    db.from("business_sites").select("live_at, learned, hidden").eq("agent_id", agentId).maybeSingle(),
    orderingOf(agentId),
  ]);
  const info = (agent?.business_info ?? {}) as { opening_hours?: unknown; address?: string; dismissed_conflicts?: string[] };
  const opening = info.opening_hours === undefined ? null : HoursSchema.safeParse(info.opening_hours);
  // What the published website says (unless the business hid it).
  const learned = site?.live_at ? learnedOf(site.learned) : null;
  const hidden = (site?.hidden ?? []) as string[];
  const website = learned ? { hours: hidden.includes(itemKey.basic("hours")) ? "" : learned.hours, address: hidden.includes(itemKey.basic("address")) ? "" : learned.address } : null;
  return findConflicts({
    opening: opening?.success ? opening.data : null,
    // Only an address the business set itself is compared (otherwise it is the website's).
    address: typeof info.address === "string" ? info.address : "",
    website,
    ordering: { enabled: ordering.enabled, pickup: ordering.pickup, delivery: ordering.delivery, pickupSameAsOpening: ordering.pickup_same_as_opening, deliverySameAsPickup: ordering.delivery_same_as_pickup, pickupHours: ordering.own_pickup_hours, deliveryHours: ordering.own_delivery_hours },
    dismissed: Array.isArray(info.dismissed_conflicts) ? info.dismissed_conflicts : [],
  });
}
