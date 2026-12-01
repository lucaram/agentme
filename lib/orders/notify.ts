import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { getOrCreateMyAgentConversation, postMessage } from "@/lib/data/chat";
import { notify } from "@/lib/social/shared";
import { fromMinor } from "@/lib/ordering/catalog";

/**
 * Telling both sides what happened to an order: the customer in their own My Agent chat (from their
 * agent), the business with a notification that opens the order. Never fails the step it reports on.
 */
export type OrderEvent = "paid" | "accepted" | "declined" | "ready" | "collected" | "expired" | "cancelled_by_customer" | "refunded_mismatch";

type Order = { id: string; buyer_user_id: string | null; buyer_agent_id: string | null; business_agent_id: string; total_amount: number; currency: string; reason: string | null; shared: { name?: string }; fulfilment: { type: string; district?: string } };

const money = (o: Order) => new Intl.NumberFormat("en-GB", { style: "currency", currency: o.currency }).format(fromMinor(o.total_amount, o.currency));

export async function announce(order: Order, event: OrderEvent) {
  try {
    const db = adminClient();
    const { data: business } = await db.from("agents").select("handle, owner_id").eq("id", order.business_agent_id).single();
    if (!business) return;
    const at = `@${business.handle}`;
    const delivery = order.fulfilment?.type === "delivery";
    const customer: Partial<Record<OrderEvent, string>> = {
      paid: `💳 Paid ${money(order)}. I've sent your order to ${at}: they have 15 minutes to accept it, or you're refunded.`,
      accepted: `👍 ${at} accepted your order. I'll tell you when it's ready.`,
      ready: delivery ? `🛵 Your order from ${at} is on its way.` : `✅ Your order from ${at} is ready to collect.`,
      declined: `↩️ ${at} couldn't take your order${order.reason ? `: "${order.reason}"` : ""}. You've been refunded ${money(order)} in full.`,
      expired: `↩️ ${at} didn't answer in time, so your order was cancelled and you've been refunded ${money(order)} in full.`,
      refunded_mismatch: `↩️ Your payment didn't match the order, so it was refunded in full. Please try again.`,
    };
    const text = customer[event];
    if (text && order.buyer_user_id && order.buyer_agent_id) {
      const conversation = await getOrCreateMyAgentConversation(order.buyer_user_id);
      // Under the order card, in the thread it was ordered in (otherwise "From your agent").
      const { data: card } = await db.from("messages").select("thread_id").eq("conversation_id", conversation.id).eq("metadata->>kind", "order_draft").eq("metadata->>order_id", order.id).limit(1).maybeSingle();
      await postMessage({ conversationId: conversation.id, from: "agent", agentId: order.buyer_agent_id, content: text, metadata: { kind: "order_update", order_id: order.id, event }, threadId: card?.thread_id ?? undefined });
    }
    const forBusiness: Partial<Record<OrderEvent, [string, boolean]>> = {
      paid: [`🛒 New paid order${delivery ? ` for delivery${order.fulfilment.district ? ` to ${order.fulfilment.district}` : ""}` : ""} (${money(order)})${order.shared.name ? ` from ${order.shared.name}` : ""}: accept within 15 minutes or it's refunded.`, true],
      cancelled_by_customer: [`The customer cancelled their order (${money(order)}). They've been refunded.`, false],
      expired: [`An order (${money(order)}) wasn't accepted within 15 minutes, so the customer was refunded.`, false],
    };
    const note = forBusiness[event];
    if (note) await notify([business.owner_id], "business", note[0], `/orders/${order.id}`, { kind: "order", needsAction: note[1] });
  } catch (error) {
    console.error("order announcement failed", order.id, event, error instanceof Error ? error.message : error);
  }
}
