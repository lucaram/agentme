import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAgent } from "@/lib/auth";
import { getAgentById } from "@/lib/data/agents";
import { getOrder } from "@/lib/orders/lifecycle";
import { fromMinor } from "@/lib/ordering/catalog";
import { LocalTime } from "@/components/LocalTime";
import { CancelOrder } from "./CancelOrder";
import { BusinessOrderActions } from "./BusinessOrderActions";
import { AutoRefresh } from "./AutoRefresh";

const STATUS: Record<string, { icon: string; text: string }> = {
  awaiting_payment: { icon: "💳", text: "Waiting for payment" },
  paid: { icon: "⏳", text: "Paid · waiting for the business to accept" },
  accepted: { icon: "👍", text: "Accepted · being prepared" },
  ready: { icon: "✅", text: "Ready to collect" },
  collected: { icon: "🛍️", text: "Collected" },
  declined: { icon: "↩️", text: "Declined by the business · refunded" },
  cancelled: { icon: "✖️", text: "Cancelled" },
  expired: { icon: "↩️", text: "The business didn't answer in time · refunded" },
};

/** One order, for the person who placed it (or the business it's for). */
export default async function OrderPage({ params, searchParams }: PageProps<"/orders/[id]">) {
  const { id } = await params;
  const { paid } = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();
  const { user, agent } = await requireAgent();
  const order = await getOrder(id);
  if (!order || (order.buyer_user_id !== user.id && order.business_agent_id !== agent.id)) notFound();
  const business = await getAgentById(order.business_agent_id);
  const money = (minor: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: order.currency }).format(fromMinor(minor, order.currency));
  const status = STATUS[order.status] ?? { icon: "•", text: order.status };
  const refunded = order.refunded_at ? ` · ${money(order.total_amount)} refunded` : order.payment_intent_id && ["declined", "cancelled", "expired"].includes(order.status) ? " · refund on its way" : "";
  const forBusiness = order.business_agent_id === agent.id;
  const moving = ["awaiting_payment", "paid", "accepted", "ready"].includes(order.status);
  return (
    <div className="space-y-4" data-testid="order">
      {moving && <AutoRefresh />}
      <div>
        <h1 className="text-lg font-semibold">{forBusiness ? `Order${order.shared.name ? ` for ${order.shared.name}` : ""}` : `Order from ${business?.display_name ?? "a business"}`}</h1>
        <p className="text-sm text-muted">Placed <LocalTime iso={order.created_at} />{order.fulfilment.type === "pickup" && order.fulfilment.at ? <> · pickup <LocalTime iso={order.fulfilment.at} /></> : null}</p>
      </div>
      {paid && order.status === "awaiting_payment" && <p className="card text-sm" role="status">Payment received by Stripe: confirming it…</p>}
      <p className="card flex items-center gap-2 text-sm" data-testid="order-status"><span aria-hidden>{status.icon}</span>{status.text}{refunded}</p>
      {forBusiness && order.status === "paid" && order.accept_by && <p className="text-sm">Accept by <b><LocalTime iso={order.accept_by} /></b>, or the customer is refunded automatically.</p>}
      {forBusiness && <BusinessOrderActions orderId={order.id} status={order.status} />}
      <ul className="card divide-y divide-border p-0">
        {order.lines.map((l) => (
          <li key={l.variant_id} className="flex justify-between gap-3 px-3 py-2 text-sm"><span>{l.title}{l.quantity > 1 ? ` × ${l.quantity}` : ""}</span><span>{money(l.unit_amount * l.quantity)}</span></li>
        ))}
        <li className="flex justify-between gap-3 px-3 py-2 text-sm font-semibold"><span>Total</span><span>{money(order.total_amount)}</span></li>
      </ul>
      {order.reason && ["declined", "cancelled", "expired"].includes(order.status) && <p className="text-sm text-muted">{order.reason}</p>}
      {order.buyer_user_id === user.id && ["awaiting_payment", "paid"].includes(order.status) && <CancelOrder orderId={order.id} paid={order.status === "paid"} />}
    </div>
  );
}
