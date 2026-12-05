import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { orderStats, type OrderForStats, type OrderStats } from "./stats";

/** The Orders dashboard for this business and period (the Customer dashboard's), or null when it has never had an order. */
export async function businessOrderStats(agentId: string, period: { start: string; end: string; days: number }): Promise<OrderStats | null> {
  const from = Date.parse(period.start), length = Date.parse(period.end) - from;
  const since = new Date(from - length).toISOString();
  // This period and the one before (for the comparison), plus whatever is open now.
  const { data } = await adminClient().from("orders")
    .select("status, total_amount, currency, created_at, paid_at, accepted_at, refunded_at, refunded_amount, reason, payment_intent_id, fulfilment, lines, closed_at, late_customer_at")
    .eq("business_agent_id", agentId)
    .or(`created_at.gte.${since},paid_at.gte.${since},status.in.(paid,time_proposed,accepted,ready)`)
    .limit(5000);
  const orders = (data ?? []) as unknown as OrderForStats[];
  if (!orders.length) {
    const { count } = await adminClient().from("orders").select("id", { count: "exact", head: true }).eq("business_agent_id", agentId);
    if (!count) return null;
  }
  return orderStats(orders, period);
}
