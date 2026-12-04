import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAgent } from "@/lib/auth";
import { getAgentById } from "@/lib/data/agents";
import { getOrder } from "@/lib/orders/lifecycle";
import { fromMinor } from "@/lib/ordering/catalog";
import { LocalTime } from "@/components/LocalTime";
import { topicLink } from "@/lib/orders/notify";
import { AutoRefresh } from "./AutoRefresh";
import { adminClient } from "@/lib/supabase/admin";
import { addressLine } from "@/lib/ordering/delivery";
import { orderingOf } from "@/lib/ordering/store";
import { whenLabel, whenOf } from "@/lib/ordering/eta";

const STATUS: Record<string, { icon: string; text: string }> = {
  awaiting_payment: { icon: "💳", text: "Waiting for payment" },
  paid: { icon: "⏳", text: "Paid · waiting for the business to accept" },
  time_proposed: { icon: "⏰", text: "The business proposed a later time · waiting for the customer's OK" },
  accepted: { icon: "👍", text: "Accepted · being prepared" },
  ready: { icon: "✅", text: "Ready to collect" },
  collected: { icon: "🛍️", text: "Collected" },
  declined: { icon: "↩️", text: "Declined by the business · refunded" },
  cancelled: { icon: "✖️", text: "Cancelled" },
  expired: { icon: "↩️", text: "The business didn't answer in time · refunded" },
};

/** A delivery's last two steps, in delivery words. */
const DELIVERY_STATUS: Record<string, { icon: string; text: string }> = {
  accepted: { icon: "👍", text: "Accepted · being prepared for delivery" },
  ready: { icon: "🛵", text: "Out for delivery" },
  collected: { icon: "🏠", text: "Delivered" },
};

/**
 * An order's receipt, for the person who placed it (or the business it's for). Read-only: everything
 * you do with an order happens in its My Agent topic.
 */
export default async function OrderPage({ params, searchParams }: PageProps<"/orders/[id]">) {
  const { id } = await params;
  const { paid } = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();
  const { user, agent } = await requireAgent();
  const order = await getOrder(id);
  if (!order || (order.buyer_user_id !== user.id && order.business_agent_id !== agent.id)) notFound();
  const business = await getAgentById(order.business_agent_id);
  const money = (minor: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: order.currency }).format(fromMinor(minor, order.currency));
  const delivery = order.fulfilment.type === "delivery";
  const status = (delivery ? DELIVERY_STATUS[order.status] : undefined) ?? STATUS[order.status] ?? { icon: "•", text: order.status };
  const refunded = order.refunded_at ? ` · ${money(order.total_amount)} refunded` : order.payment_intent_id && ["declined", "cancelled", "expired"].includes(order.status) ? " · refund on its way" : "";
  const forBusiness = order.business_agent_id === agent.id;
  // Its My Agent topic: where the order is followed and handled.
  const { data: topic } = await adminClient().from("agent_threads").select("id, conversation_id").eq("order_id", order.id).eq("owner_id", forBusiness ? (business?.owner_id ?? "") : (order.buyer_user_id ?? "")).maybeSingle();
  // Offers: only while the customer's consent stands (they can withdraw it any time).
  const offers = forBusiness && order.buyer_user_id
    ? Boolean((await adminClient().from("marketing_consents").select("user_id").eq("user_id", order.buyer_user_id).eq("business_agent_id", order.business_agent_id).maybeSingle()).data)
    : false;
  const moving = ["awaiting_payment", "paid", "time_proposed", "accepted", "ready"].includes(order.status);
  const when = whenOf(order.fulfilment);
  const whenText = when ? whenLabel(when, (await orderingOf(order.business_agent_id)).timezone) : null;
  return (
    <div className="space-y-4" data-testid="order">
      {moving && <AutoRefresh />}
      <div>
        <h1 className="text-lg font-semibold">{forBusiness ? `Order${order.shared.name ? ` for ${order.shared.name}` : ""}` : `Order from ${business?.display_name ?? "a business"}`}</h1>
        <p className="text-sm text-muted">Placed <LocalTime iso={order.created_at} />{whenText ? <> · {delivery ? "delivery" : "pickup"} <span data-testid="order-when">{whenText}</span></> : null}</p>
      </div>
      {paid && order.status === "awaiting_payment" && <p className="card text-sm" role="status">Payment received by Stripe: confirming it…</p>}
      <p className="card flex items-center gap-2 text-sm" data-testid="order-status"><span aria-hidden>{status.icon}</span>{status.text}{refunded}</p>
      {forBusiness && order.status === "paid" && order.accept_by && <p className="text-sm">Accept by <b><LocalTime iso={order.accept_by} /></b>, or the customer is refunded automatically.</p>}
      {delivery && (
        <div className="card space-y-1 text-sm" data-testid="order-delivery">
          <p className="font-medium">🛵 Delivery{order.fulfilment.district ? ` · ${order.fulfilment.district}` : ""}</p>
          {order.shared.address ? (
            <>
              <p>{order.shared.name ? `${order.shared.name}, ` : ""}{addressLine(order.shared.address)}</p>
              {order.shared.phone && <p>📞 <a href={`tel:${order.shared.phone.replace(/[^d+]/g, "")}`} className="underline">{order.shared.phone}</a></p>}
              {order.shared.address.instructions && <p className="text-muted">“{order.shared.address.instructions}”</p>}
              <p className="text-xs text-muted">{forBusiness ? "For this order only: removed 90 days after it was placed." : "Shared with the business for this order only: removed after 90 days."}</p>
            </>
          ) : (
            <p className="text-muted">The address and phone number were removed 90 days after the order.</p>
          )}
        </div>
      )}
      {forBusiness && offers && <p className="text-sm" data-testid="order-offers-consent">✓ {order.shared.name ?? "The customer"} is happy to hear about your offers.</p>}
      <ul className="card divide-y divide-border p-0">
        {order.lines.map((l) => (
          <li key={l.variant_id} className="flex justify-between gap-3 px-3 py-2 text-sm"><span>{l.title}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</span><span>{money(l.unit_amount * l.quantity)}</span></li>
        ))}
        <li className="flex justify-between gap-3 px-3 py-2 text-sm font-semibold"><span>Total</span><span>{money(order.total_amount)}</span></li>
      </ul>
      {order.reason && ["declined", "cancelled", "expired"].includes(order.status) && <p className="text-sm text-muted">{order.reason}</p>}
      {topic && <Link href={topicLink(topic)} className="btn-primary inline-block" data-testid="open-in-my-agent">Open in My Agent</Link>}
    </div>
  );
}
