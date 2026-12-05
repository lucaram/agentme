import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { notify } from "@/lib/social/shared";

/**
 * Disconnecting a business's Stripe account from AGENTME: its agent stops taking orders, and the link is
 * kept (marked) so reconnecting uses the same account. From AGENTME it waits until no order still needs
 * that account (being paid, waiting, being prepared, or a refund still to go through); from inside
 * Stripe it can't wait, so the business is told.
 */
const OPEN = ["awaiting_payment", "paid", "time_proposed", "accepted", "ready"];

/** Orders that still need the business's Stripe account: open ones, and closed ones whose refund hasn't gone through. */
export async function ordersNeedingStripe(agentId: string): Promise<number> {
  const db = adminClient();
  const [{ count: open }, { count: refunds }] = await Promise.all([
    db.from("orders").select("id", { count: "exact", head: true }).eq("business_agent_id", agentId).in("status", OPEN),
    db.from("orders").select("id", { count: "exact", head: true }).eq("business_agent_id", agentId).in("status", ["declined", "cancelled", "expired"]).not("payment_intent_id", "is", null).is("refunded_at", null),
  ]);
  return (open ?? 0) + (refunds ?? 0);
}

export async function disconnectStripe(agentId: string, by: "business" | "stripe"): Promise<{ error?: string }> {
  const db = adminClient();
  if (by === "business") {
    const waiting = await ordersNeedingStripe(agentId);
    if (waiting) return { error: `${waiting} ${waiting === 1 ? "order still needs" : "orders still need"} your Stripe account (being paid, prepared or refunded). Finish or refund ${waiting === 1 ? "it" : "them"} in My Agent first.` };
  }
  const now = new Date().toISOString();
  const { data } = await db.from("business_stripe").update({ disconnected_at: now, updated_at: now }).eq("agent_id", agentId).is("disconnected_at", null).select("agent_id");
  if (!data?.length) return { error: "Stripe isn't connected." };
  // No payments, no orders.
  await db.from("business_ordering").update({ enabled: false, updated_at: now }).eq("agent_id", agentId);
  if (by === "stripe") {
    const { data: agent } = await db.from("agents").select("owner_id").eq("id", agentId).maybeSingle();
    if (agent) await notify([agent.owner_id], "business", "Stripe was disconnected from AGENTME in your Stripe account, so your agent stopped taking orders. Reconnect in My Business → What your agent knows about your business → Orders.", "/business", { kind: "stripe_disconnected", needsAction: true });
  }
  return {};
}

/** Stripe says a business disconnected AGENTME from inside its Stripe account. */
export async function disconnectedInStripe(accountId: string) {
  const { data } = await adminClient().from("business_stripe").select("agent_id").eq("stripe_account_id", accountId).maybeSingle();
  if (data) await disconnectStripe(data.agent_id, "stripe");
}
