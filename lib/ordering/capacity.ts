import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import type { OrderingSettings } from "./catalog";
import { timesFor } from "./pickup";
import { withRoom, type Way, type When } from "./eta";

/** Orders that hold a place in a window: being paid, paid, waiting on a new time, accepted or ready. */
const HOLDING = ["awaiting_payment", "paid", "time_proposed", "accepted", "ready"];

/** The times of the business's open orders from `from` to a day later (the windows they fill). */
export async function takenTimes(agentId: string, from: Date): Promise<string[]> {
  const start = new Date(from.getTime() - 15 * 60_000).toISOString();
  const end = new Date(from.getTime() + 26 * 3_600_000).toISOString();
  const { data } = await adminClient().from("orders").select("fulfilment").eq("business_agent_id", agentId).in("status", HOLDING)
    .gte("fulfilment->>at", start).lt("fulfilment->>at", end).limit(2000);
  return (data ?? []).map((o) => (o.fulfilment as { at?: string } | null)?.at).filter((at): at is string => Boolean(at));
}

/**
 * This order in a window with room (the business's "most orders per 15 minutes"): the same When if it
 * fits, a later one if not, null if there's no room in the next day. Always the same When with no limit.
 */
export async function roomFor(agentId: string, s: OrderingSettings, way: Way, when: When, now = new Date()): Promise<When | null> {
  if (!s.slot_capacity) return when;
  return withRoom(when, way, timesFor(s, way, now), now, await takenTimes(agentId, new Date(when.at)), s.slot_capacity);
}
