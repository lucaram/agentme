import Link from "next/link";
import { adminClient } from "@/lib/supabase/admin";
import { LocalTime } from "@/components/LocalTime";
import { fromMinor } from "@/lib/ordering/catalog";

const LABEL: Record<string, string> = { paid: "⏳ To accept", accepted: "👍 Accepted", ready: "✅ Ready", collected: "🛍️ Collected", declined: "↩️ Declined", cancelled: "✖️ Cancelled", expired: "↩️ Not answered" };

const DELIVERY_LABEL: Record<string, string> = { ready: "🛵 Out", collected: "🏠 Delivered" };

/** Orders that need the business now (paid, accepted, ready), then the latest few that are done. */
export async function LiveOrders({ agentId }: { agentId: string }) {
  const db = adminClient();
  const [{ data: open }, { data: done }] = await Promise.all([
    db.from("orders").select("id, status, total_amount, currency, shared, fulfilment, accept_by, created_at").eq("business_agent_id", agentId).in("status", ["paid", "accepted", "ready"]).order("created_at"),
    db.from("orders").select("id, status, total_amount, currency, shared, fulfilment, accept_by, created_at").eq("business_agent_id", agentId).in("status", ["collected", "declined", "cancelled", "expired"]).not("paid_at", "is", null).order("created_at", { ascending: false }).limit(5),
  ]);
  const rows = [...(open ?? []), ...(done ?? [])];
  if (!rows.length) return null;
  return (
    <section className="space-y-2" aria-label="Orders" data-testid="live-orders">
      <h3 className="font-medium">Orders{open?.length ? ` · ${open.length} open` : ""}</h3>
      <ul className="divide-y divide-border rounded-xl border border-border">
        {rows.map((o) => {
          const who = (o.shared as { name?: string })?.name;
          const { at, type, district } = (o.fulfilment ?? {}) as { at?: string; type?: string; district?: string };
          const delivery = type === "delivery";
          return (
            <li key={o.id}>
              <Link href={`/orders/${o.id}`} className="flex items-center gap-3 px-3 py-2.5 text-sm hover:bg-accent-soft" data-testid="live-order">
                <span className="w-28 shrink-0 text-xs">{(delivery && DELIVERY_LABEL[o.status]) || LABEL[o.status] || o.status}</span>
                <span className="min-w-0 flex-1 truncate">{who ?? "Customer"}{at ? <> · {delivery ? `🛵 ${district ?? "delivery"}` : "pickup"} <LocalTime iso={at} /></> : null}</span>
                <span className="shrink-0">{new Intl.NumberFormat("en-GB", { style: "currency", currency: o.currency }).format(fromMinor(o.total_amount, o.currency))}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
