import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { typicalMinutes } from "@/lib/ordering/eta";

export type Learned = { pickup: { minutes: number; orders: number } | null; delivery: { minutes: number; orders: number } | null };

/**
 * How long the business's orders really take, from its last 60 days of "as soon as possible" orders
 * (a chosen time says nothing about speed): a pickup from paid to marked ready, a delivery from paid
 * to marked delivered. Null for each until there are 10 such orders.
 */
export async function learnedTimes(agentId: string): Promise<Learned> {
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const { data } = await adminClient().from("orders").select("status, fulfilment, paid_at, ready_at, closed_at")
    .eq("business_agent_id", agentId).gte("paid_at", since).eq("fulfilment->>asap", "true")
    .order("paid_at", { ascending: false }).limit(200);
  const minutes = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 60_000;
  const rows = (data ?? []).map((o) => ({ ...o, type: (o.fulfilment as { type?: string } | null)?.type }));
  return {
    pickup: typicalMinutes(rows.filter((o) => o.type === "pickup" && o.paid_at && o.ready_at).map((o) => minutes(o.paid_at!, o.ready_at!))),
    delivery: typicalMinutes(rows.filter((o) => o.type === "delivery" && o.status === "collected" && o.paid_at && o.closed_at).map((o) => minutes(o.paid_at!, o.closed_at!))),
  };
}
