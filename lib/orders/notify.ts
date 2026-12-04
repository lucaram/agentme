import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { getOrCreateMyAgentConversation, postMessage } from "@/lib/data/chat";
import { notify } from "@/lib/social/shared";
import { fromMinor } from "@/lib/ordering/catalog";
import { orderingOf } from "@/lib/ordering/store";
import { fullLabel, timesLabel, whenLabel, whenOf } from "@/lib/ordering/eta";
import { isDeliveryLine } from "@/lib/ordering/delivery";
import type { OrderRow } from "./lifecycle";

/**
 * Orders live in My Agent, for both sides. Each order has its own topic: the customer's (the one they
 * ordered in) and the business's (opened when the order is paid, with a card to accept, decline, mark
 * ready and collected). Every step moves both topics to the right list ("Needs your attention", "In
 * progress", done), the customer hears what happened in their topic, and the business gets a
 * notification that opens its topic. Never fails the step it reports on.
 */
export type OrderEvent = "paid" | "accepted" | "declined" | "ready" | "collected" | "expired" | "cancelled_by_customer" | "cancelled_unpaid" | "unpaid" | "refunded_mismatch"
  | "time_proposed" | "new_time_confirmed" | "new_time_declined" | "new_time_expired" | "late_business" | "late_customer" | "courier_booked" | "courier_update" | "accept_reminder";

type Order = Pick<OrderRow, "id" | "status" | "buyer_user_id" | "buyer_agent_id" | "business_agent_id" | "total_amount" | "currency" | "reason" | "shared" | "fulfilment" | "lines" | "accept_by" | "payment_intent_id">;

const money = (o: Pick<Order, "total_amount" | "currency">) => new Intl.NumberFormat("en-GB", { style: "currency", currency: o.currency }).format(fromMinor(o.total_amount, o.currency));

/** Where an order stands, for the customer's topic and for the business's (see TOPIC_LABELS). */
export function orderStates(o: Pick<Order, "status" | "fulfilment" | "payment_intent_id">): { customer: string; business: string | null } {
  const delivery = o.fulfilment?.type === "delivery";
  switch (o.status) {
    case "awaiting_payment": return { customer: "order_paying", business: null };
    case "paid": return { customer: "order_waiting", business: "order_to_accept" };
    case "time_proposed": return { customer: "order_new_time", business: "order_new_time_sent" };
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

/** The icon on a note in the business's topic (the rest: ↩️). */
const NOTE_ICON: Partial<Record<OrderEvent, string>> = { new_time_confirmed: "👍", late_business: "⚠️", late_customer: "⏰", accept_reminder: "⏰" };

export async function announce(order: Order, event: OrderEvent) {
  try {
    const db = adminClient();
    const { data: business } = await db.from("agents").select("id, handle, display_name, owner_id").eq("id", order.business_agent_id).single();
    if (!business) return;
    const at = `@${business.handle}`;
    const delivery = order.fulfilment?.type === "delivery";
    const states = orderStates(order);
    const settings = await orderingOf(business.id);
    const now = new Date();
    const when = whenOf(order.fulfilment);
    // "19:30–19:45" (today), with the day another day; a pickup's is the time it's ready.
    const t = when ? timesLabel(when, settings.timezone, now) : "";
    const proposed = order.fulfilment.proposed ? timesLabel(whenOf(order.fulfilment.proposed)!, settings.timezone, now) : "";
    const confirmBy = order.accept_by ? new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(order.accept_by)) : "";
    const who = order.shared.name ?? "The customer";
    const courier = order.fulfilment.courier;
    const clock = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

    // The business: a topic of its own for a paid order, with the card to act on it.
    let bizTopic = await businessThread(order.id, business.owner_id);
    if (event === "paid" && !bizTopic) {
      const conversation = await getOrCreateMyAgentConversation(business.owner_id);
      const whenText = when ? whenLabel(when, settings.timezone) : "";
      const acceptBy = confirmBy;
      const who = order.shared.name ?? "a customer";
      const { data: created, error: topicError } = await db.from("agent_threads").insert({
        owner_id: business.owner_id, conversation_id: conversation.id, order_id: order.id, order_state: states.business,
        title: `Order from ${who} · ${delivery ? "delivery" : "pickup"} ${when ? `${when.asap ? "ASAP " : ""}${fullLabel(when, settings.timezone)}` : ""}`.slice(0, 80),
      }).select("id, conversation_id").single();
      if (!created) throw new Error(`couldn't open the business's order topic: ${topicError?.message}`);
      {
        bizTopic = created;
        await postMessage({
          conversationId: conversation.id, threadId: created.id, from: "agent", agentId: business.id,
          content: `🛒 New order from ${who}: ${itemsText(order)} · ${money(order)} · ${delivery ? `delivery${order.fulfilment.district ? ` to ${order.fulfilment.district}` : ""}` : "pickup"} ${whenText}.${acceptBy ? ` Accept it by ${acceptBy}, or the customer is refunded automatically.` : ""}`,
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
      accepted: order.fulfilment.later
        ? `👍 ${at} accepted your order. They're running ${order.fulfilment.later} minutes behind, so it'll ${delivery ? `now arrive ${t}` : `now be ready by ${t}`}. I'll tell you when it's ${delivery ? "on its way" : "ready"}.`
        : `👍 ${at} accepted your order: ${delivery ? `arriving ${t}` : `ready ${when?.asap ? "around" : "by"} ${t}`}. I'll tell you when it's ${delivery ? "on its way" : "ready"}.`,
      time_proposed: `⏰ ${at} can't make ${t}: they can ${delivery ? "deliver it" : "have it ready by"} ${proposed} instead (${order.fulfilment.proposed?.later ?? 0} minutes later). Is that OK? Confirm by ${confirmBy}, or your order is cancelled and you're refunded ${money(order)} in full.`,
      new_time_confirmed: `👍 Great: ${at} is preparing your order, ${delivery ? `arriving ${t}` : `ready by ${t}`}. I'll tell you when it's ${delivery ? "on its way" : "ready"}.`,
      new_time_declined: `↩️ OK, I've cancelled your order with ${at}. You've been refunded ${money(order)} in full.`,
      new_time_expired: `↩️ You didn't confirm ${at}'s new time, so your order was cancelled and you've been refunded ${money(order)} in full.`,
      ready: delivery
        ? `🛵 Your order from ${at} is on its way${courier && !courier.own ? ` with ${courier.name}` : ""}${order.fulfilment.eta && order.fulfilment.eta_minutes ? `: arriving in about ${order.fulfilment.eta_minutes} minutes (around ${clock(order.fulfilment.eta)})` : ""}.${courier?.tracking_url ? " You can track it below." : ""}`
        : `✅ Your order from ${at} is ready to collect.`,
      collected: delivery ? `🏠 Your order was delivered. Enjoy!` : `🛍️ Your order was collected. Enjoy!`,
      declined: `↩️ ${at} couldn't take your order${order.reason ? `: "${order.reason}"` : ""}. You've been refunded ${money(order)} in full.`,
      expired: `↩️ ${at} didn't answer in time, so your order was cancelled and you've been refunded ${money(order)} in full.`,
      unpaid: `The payment wasn't finished, so nothing was ordered from ${at}.`,
      courier_update: `🛵 Update on your order from ${at}${courier && !courier.own ? ` (with ${courier.name})` : ""}: ${order.fulfilment.eta ? `now arriving around ${clock(order.fulfilment.eta)}` : "it's on its way"}.${courier?.tracking_url ? " You can track it below." : ""}`,
      courier_booked: courier && !courier.own
        ? `🛵 ${at} has booked ${courier.name} to deliver your order${order.fulfilment.eta ? `, arriving around ${clock(order.fulfilment.eta)}` : ""}.${courier.tracking_url ? " You can track it below." : ""}`
        : `🛵 ${at} is delivering your order with its own staff. You can track it below.`,
      late_customer: delivery
        ? (order.status === "ready" ? `⏰ Sorry, your order from ${at} is taking longer than expected. It's on its way, and I've let them know.` : `⏰ Sorry, your order from ${at} is running late: it was due ${t}. I've let them know. You can also message them in your chat with ${at}.`)
        : `⏰ Sorry, your order from ${at} isn't ready yet: it was due ${t}. I've let them know.`,
      refunded_mismatch: `↩️ Your payment didn't match the order, so it was refunded in full. Please try again.`,
    };
    const text = customer[event];
    if (text && order.buyer_user_id && order.buyer_agent_id) {
      const conversation = await getOrCreateMyAgentConversation(order.buyer_user_id);
      const { data: own } = await db.from("agent_threads").select("id").eq("order_id", order.id).eq("owner_id", order.buyer_user_id).maybeSingle();
      await postMessage({ conversationId: conversation.id, from: "agent", agentId: order.buyer_agent_id, content: text, metadata: { kind: "order_update", order_id: order.id, event, ...((event === "courier_booked" || event === "ready" || event === "courier_update") && courier?.tracking_url ? { tracking_url: courier.tracking_url } : {}) }, threadId: own?.id });
    }

    // The business: a note in its topic when the customer (or the clock) closed the order, and a notification
    // that opens the topic. The "new order" notification stays pinned until the order is answered.
    const link = bizTopic ? topicLink(bizTopic) : null;
    const forBusiness: Partial<Record<OrderEvent, [string, boolean]>> = {
      paid: [`🛒 New paid order${delivery ? ` for delivery${order.fulfilment.district ? ` to ${order.fulfilment.district}` : ""}` : ""} (${money(order)})${order.shared.name ? ` from ${order.shared.name}` : ""}: accept within 15 minutes or it's refunded.`, true],
      cancelled_by_customer: [`The customer cancelled their order (${money(order)}). They've been refunded.`, false],
      expired: [`An order (${money(order)}) wasn't accepted within 15 minutes, so the customer was refunded.`, false],
      new_time_confirmed: [`${who} is OK with the new time (${t}): prepare the order.`, false],
      accept_reminder: [`5 minutes left to accept ${order.shared.name ? `${order.shared.name}'s` : "a"} order (${money(order)}), or the customer is refunded automatically.`, true],
      late_business: [delivery ? `${who}'s order is due ${t} and isn't out for delivery yet.` : `${who}'s order is due ${t} and isn't ready yet.`, false],
      late_customer: [`${who} has been told their order is running late (it was due ${t}).`, false],
      new_time_declined: [`${who} couldn't make the new time, so the order was cancelled and they were refunded (${money(order)}).`, false],
      new_time_expired: [`${who} didn't confirm the new time within 15 minutes, so the order was cancelled and they were refunded (${money(order)}).`, false],
    };
    const note = forBusiness[event];
    if (note && bizTopic && event !== "paid") await postMessage({ conversationId: bizTopic.conversation_id, threadId: bizTopic.id, from: "agent", agentId: business.id, content: `${NOTE_ICON[event] ?? "↩️"} ${note[0]}`, metadata: { kind: "order_update", order_id: order.id, event } });
    if (note && link) await notify([business.owner_id], "business", `${NOTE_ICON[event] ? `${NOTE_ICON[event]} ` : ""}${note[0]}`, link, { kind: "order", needsAction: note[1] });
    // Answered (anything but the order arriving, or the reminder to answer it): its pinned alerts are done.
    if (event !== "paid" && event !== "accept_reminder" && link) await db.from("notices").update({ resolved_at: new Date().toISOString() }).eq("user_id", business.owner_id).eq("kind", "order").eq("link", link).is("resolved_at", null);
  } catch (error) {
    console.error("order announcement failed", order.id, event, error instanceof Error ? error.message : error);
  }
}
