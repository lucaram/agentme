import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { getOrCreateMyAgentConversation, postMessage } from "@/lib/data/chat";
import { notify } from "@/lib/social/shared";
import { fromMinor } from "@/lib/ordering/catalog";
import { orderingOf } from "@/lib/ordering/store";
import { pickupLabel } from "@/lib/ordering/pickup";
import { isDeliveryLine } from "@/lib/ordering/delivery";
import type { OrderRow } from "./lifecycle";

/**
 * Orders live in My Agent, for both sides. Each order has its own topic: the customer's (the one they
 * ordered in) and the business's (opened when the order is paid, with a card to accept, decline, mark
 * ready and collected). Every step moves both topics to the right list ("Needs your attention", "In
 * progress", done), the customer hears what happened in their topic, and the business gets a
 * notification that opens its topic. Never fails the step it reports on.
 */
export type OrderEvent = "paid" | "accepted" | "declined" | "ready" | "collected" | "expired" | "cancelled_by_customer" | "cancelled_unpaid" | "unpaid" | "refunded_mismatch";

type Order = Pick<OrderRow, "id" | "status" | "buyer_user_id" | "buyer_agent_id" | "business_agent_id" | "total_amount" | "currency" | "reason" | "shared" | "fulfilment" | "lines" | "accept_by" | "payment_intent_id">;

const money = (o: Pick<Order, "total_amount" | "currency">) => new Intl.NumberFormat("en-GB", { style: "currency", currency: o.currency }).format(fromMinor(o.total_amount, o.currency));

/** Where an order stands, for the customer's topic and for the business's (see TOPIC_LABELS). */
export function orderStates(o: Pick<Order, "status" | "fulfilment" | "payment_intent_id">): { customer: string; business: string | null } {
  const delivery = o.fulfilment?.type === "delivery";
  switch (o.status) {
    case "awaiting_payment": return { customer: "order_paying", business: null };
    case "paid": return { customer: "order_waiting", business: "order_to_accept" };
    case "accepted": return { customer: "order_preparing", business: "order_preparing" };
    case "ready": return delivery ? { customer: "order_on_way", business: "order_on_way" } : { customer: "order_ready", business: "order_ready" };
    case "collected": return delivery ? { customer: "order_delivered", business: "order_delivered" } : { customer: "order_collected", business: "order_collected" };
    case "declined": return { customer: "order_refunded", business: "order_declined" };
    case "expired": return { customer: "order_refunded", business: "order_missed" };
    default: return { customer: o.payment_intent_id ? "order_refunded" : "order_cancelled", business: "order_cancelled" };
  }
}

/** "2 × Chicken Briyani, Naan" */
const itemsText = (o: Pick<Order, "lines">) => o.lines.filter((l) => !isDeliveryLine(l)).map((l) => `${l.quantity > 1 ? `${l.quantity} × ` : ""}${l.title}`).join(", ");

/** The business's My Agent topic for this order (null until it's paid). */
export async function businessThread(orderId: string, ownerId: string) {
  const { data } = await adminClient().from("agent_threads").select("id, conversation_id").eq("order_id", orderId).eq("owner_id", ownerId).maybeSingle();
  return data;
}

/** A link that opens a My Agent topic. */
export const topicLink = (t: { id: string; conversation_id: string }) => `/chats/${t.conversation_id}?t=${t.id}`;

export async function announce(order: Order, event: OrderEvent) {
  try {
    const db = adminClient();
    const { data: business } = await db.from("agents").select("id, handle, display_name, owner_id").eq("id", order.business_agent_id).single();
    if (!business) return;
    const at = `@${business.handle}`;
    const delivery = order.fulfilment?.type === "delivery";
    const states = orderStates(order);

    // The business: a topic of its own for a paid order, with the card to act on it.
    let bizTopic = await businessThread(order.id, business.owner_id);
    if (event === "paid" && !bizTopic) {
      const conversation = await getOrCreateMyAgentConversation(business.owner_id);
      const settings = await orderingOf(business.id);
      const when = order.fulfilment.at ? pickupLabel(new Date(order.fulfilment.at), settings.timezone) : "";
      const acceptBy = order.accept_by ? new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(order.accept_by)) : "";
      const who = order.shared.name ?? "a customer";
      const { data: created, error: topicError } = await db.from("agent_threads").insert({
        owner_id: business.owner_id, conversation_id: conversation.id, order_id: order.id, order_state: states.business,
        title: `Order from ${who} · ${delivery ? "delivery" : "pickup"} ${when}`.slice(0, 80),
      }).select("id, conversation_id").single();
      if (!created) throw new Error(`couldn't open the business's order topic: ${topicError?.message}`);
      {
        bizTopic = created;
        await postMessage({
          conversationId: conversation.id, threadId: created.id, from: "agent", agentId: business.id,
          content: `🛒 New order from ${who}: ${itemsText(order)} · ${money(order)} · ${delivery ? `delivery${order.fulfilment.district ? ` to ${order.fulfilment.district}` : ""}` : "pickup"} ${when}.${acceptBy ? ` Accept it by ${acceptBy}, or the customer is refunded automatically.` : ""}`,
          metadata: { kind: "order_received", order_id: order.id },
        });
      }
    }
    // Both topics: where the order stands now.
    await db.from("agent_threads").update({ order_state: states.customer }).eq("order_id", order.id).eq("owner_id", order.buyer_user_id ?? "");
    if (states.business) await db.from("agent_threads").update({ order_state: states.business }).eq("order_id", order.id).eq("owner_id", business.owner_id);

    // The customer: what happened, in the topic they ordered in.
    const customer: Partial<Record<OrderEvent, string>> = {
      paid: `💳 Paid ${money(order)}. I've sent your order to ${at}: they have 15 minutes to accept it, or you're refunded.`,
      accepted: `👍 ${at} accepted your order. I'll tell you when it's ${delivery ? "on its way" : "ready"}.`,
      ready: delivery ? `🛵 Your order from ${at} is on its way.` : `✅ Your order from ${at} is ready to collect.`,
      collected: delivery ? `🏠 Your order was delivered. Enjoy!` : `🛍️ Your order was collected. Enjoy!`,
      declined: `↩️ ${at} couldn't take your order${order.reason ? `: "${order.reason}"` : ""}. You've been refunded ${money(order)} in full.`,
      expired: `↩️ ${at} didn't answer in time, so your order was cancelled and you've been refunded ${money(order)} in full.`,
      unpaid: `The payment wasn't finished, so nothing was ordered from ${at}.`,
      refunded_mismatch: `↩️ Your payment didn't match the order, so it was refunded in full. Please try again.`,
    };
    const text = customer[event];
    if (text && order.buyer_user_id && order.buyer_agent_id) {
      const conversation = await getOrCreateMyAgentConversation(order.buyer_user_id);
      const { data: own } = await db.from("agent_threads").select("id").eq("order_id", order.id).eq("owner_id", order.buyer_user_id).maybeSingle();
      await postMessage({ conversationId: conversation.id, from: "agent", agentId: order.buyer_agent_id, content: text, metadata: { kind: "order_update", order_id: order.id, event }, threadId: own?.id });
    }

    // The business: a note in its topic when the customer (or the clock) closed the order, and a notification
    // that opens the topic. The "new order" notification stays pinned until the order is answered.
    const link = bizTopic ? topicLink(bizTopic) : null;
    const forBusiness: Partial<Record<OrderEvent, [string, boolean]>> = {
      paid: [`🛒 New paid order${delivery ? ` for delivery${order.fulfilment.district ? ` to ${order.fulfilment.district}` : ""}` : ""} (${money(order)})${order.shared.name ? ` from ${order.shared.name}` : ""}: accept within 15 minutes or it's refunded.`, true],
      cancelled_by_customer: [`The customer cancelled their order (${money(order)}). They've been refunded.`, false],
      expired: [`An order (${money(order)}) wasn't accepted within 15 minutes, so the customer was refunded.`, false],
    };
    const note = forBusiness[event];
    if (note && bizTopic && event !== "paid") await postMessage({ conversationId: bizTopic.conversation_id, threadId: bizTopic.id, from: "agent", agentId: business.id, content: `↩️ ${note[0]}`, metadata: { kind: "order_update", order_id: order.id, event } });
    if (note && link) await notify([business.owner_id], "business", note[0], link, { kind: "order", needsAction: note[1] });
    if (event !== "paid" && link) await db.from("notices").update({ resolved_at: new Date().toISOString() }).eq("user_id", business.owner_id).eq("kind", "order").eq("link", link).is("resolved_at", null);
  } catch (error) {
    console.error("order announcement failed", order.id, event, error instanceof Error ? error.message : error);
  }
}
