"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { AuthenticationResponseJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { requireAgent } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { asJson } from "@/lib/data/json";
import { getOrCreateMyAgentConversation } from "@/lib/data/chat";
import { buildCartMandate } from "@/lib/mandates/cart";
import { approvalOptions, approveMandate, createMandate } from "@/lib/mandates/store";
import { publicCatalog } from "@/lib/ordering/store";
import { pickupProblem, timesFor } from "@/lib/ordering/pickup";
import { roomFor } from "@/lib/ordering/capacity";
import { siteOf } from "@/lib/ordering/courier";
import { LATER_CHOICES, SMALL_DELAY_MINUTES, later, refreshed, timesLabel, whenLabel, whenOf } from "@/lib/ordering/eta";
import { orderingOf } from "@/lib/ordering/store";
import { addressLine, deliveryLine, districtOf, sharedAddress } from "@/lib/ordering/delivery";
import { getAddress } from "@/lib/ordering/buyer";
import { getOrder, placeOrder } from "@/lib/orders/lifecycle";
import type { OrderDraft } from "@/lib/ordering/agent-order";

type Fail = { error: string };

/** The order card in your own My Agent chat, still waiting for approval. */
async function ownDraft(messageId: string) {
  const { user, agent } = await requireAgent();
  if (!z.uuid().safeParse(messageId).success) return null;
  const own = await getOrCreateMyAgentConversation(user.id);
  const { data } = await adminClient().from("messages").select("id, conversation_id, thread_id, sender_agent_id, metadata").eq("id", messageId).maybeSingle();
  const draft = data?.metadata as OrderDraft | undefined;
  if (!data || data.conversation_id !== own.id || data.sender_agent_id !== agent.id || draft?.kind !== "order_draft") return null;
  return { user, agent, draft, threadId: data.thread_id };
}

const setDraft = async (messageId: string, draft: OrderDraft) => {
  await adminClient().from("messages").update({ metadata: asJson(draft) }).eq("id", messageId);
  revalidatePath("/chats", "layout");
};

/**
 * "Approve & pay": the order checked again (prices, the delivery fee and area, and the time can change
 * while the card waits), turned into an AP2 cart mandate with exactly what the business will receive,
 * and the passkey prompt for it.
 */
export async function prepareOrderAction(messageId: string, choice: { addressId?: string; offers?: boolean } = {}): Promise<{ mandateId: string; options: PublicKeyCredentialRequestOptionsJSON } | Fail> {
  const own = await ownDraft(messageId);
  if (!own) return { error: "Not found." };
  const { user, agent, draft } = own;
  if (draft.status !== "draft") return { error: draft.status === "placed" ? "This order was already placed." : "This order was cancelled." };
  const catalog = await publicCatalog(draft.business.handle);
  if (!catalog || catalog.agentId !== draft.business.agent_id) return { error: `@${draft.business.handle} isn't taking orders right now.` };
  const s = catalog.settings;
  if (s.paused_until) return { error: `@${draft.business.handle} has paused new orders for now. Please try again later.` };
  const soldOut = draft.lines.find((l) => catalog.soldOut.variants.includes(l.variant_id));
  if (soldOut) return { error: `${soldOut.title} is sold out today. Ask me again for an up-to-date order.` };
  const way = draft.way === "delivery" ? "delivery" : "pickup";
  if (!(way === "delivery" ? s.delivery : s.pickup)) return { error: `@${draft.business.handle} doesn't do ${way === "delivery" ? "deliveries" : "pickups"} right now. Ask me again.` };
  const prices = new Map(catalog.products.flatMap((p) => p.variants.map((v) => [v.id, v.price.amount] as const)));
  const changed = draft.lines.find((l) => prices.get(l.variant_id) !== l.unit_amount);
  if (changed) return { error: `${changed.title} has changed or isn't available. Ask me again for an up-to-date order.` };
  // "As soon as possible" is from now (the card may have waited a while); a chosen time must still work.
  const fresh = refreshed({ at: draft.at, until: draft.until, asap: draft.asap }, way, timesFor(s, way).notice_minutes, new Date());
  const problem = pickupProblem(new Date(fresh.at), timesFor(s, way), new Date(), way);
  if (problem) return { error: `${problem} Ask me again with a new time.` };
  // Still room in that window (the business takes only so many orders in each 15 minutes)?
  const when = await roomFor(catalog.agentId, s, way, fresh);
  if (!when || (when.at !== fresh.at && !fresh.asap)) return { error: `@${draft.business.handle} is now fully booked at that time. Ask me again for another time.` };
  if (when.at !== draft.at) await setDraft(messageId, { ...draft, at: when.at, until: when.until, at_label: whenLabel(when, s.timezone) });

  // For a pickup, the business learns only the name to hand it over to; for a delivery, also where and a number to call.
  let shared: { name: string; phone?: string; address?: ReturnType<typeof sharedAddress>; offers?: boolean } = { name: draft.share_name };
  const asap = when.asap ? { asap: true } : {};
  let fulfilment: { type: "pickup"; at: string; asap?: boolean } | { type: "delivery"; at: string; until?: string; asap?: boolean; district: string } = { type: "pickup", at: when.at, ...asap };
  const lines = [...draft.lines];
  if (way === "delivery") {
    if (s.delivery_fee !== draft.delivery_fee) return { error: "The delivery fee has changed. Ask me again for an up-to-date order." };
    const addressId = choice.addressId ?? draft.address_id;
    const address = addressId && z.uuid().safeParse(addressId).success ? await getAddress(user.id, addressId) : null;
    if (!address) return { error: "Choose one of your addresses." };
    const district = districtOf(address.postcode);
    if (!district || !s.delivery_areas.includes(district)) return { error: `@${draft.business.handle} doesn't deliver to ${address.postcode}.` };
    shared = { ...shared, phone: address.phone, address: sharedAddress(address) };
    fulfilment = { type: "delivery", at: when.at, ...(when.until ? { until: when.until } : {}), ...asap, district };
    if (draft.delivery_fee > 0) lines.push(deliveryLine(draft.business.agent_id, draft.delivery_fee));
  }
  // Offers: only if they ticked it (it's unticked to start with).
  if (choice.offers === true) shared.offers = true;
  const mandate = buildCartMandate({
    orderId: crypto.randomUUID(),
    merchant: { agent_id: draft.business.agent_id, handle: draft.business.handle, name: draft.business.name },
    buyer: { agent_id: agent.id }, currency: draft.currency, lines, fulfilment, shared,
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  const created = await createMandate(user.id, mandate);
  if ("error" in created) return created;
  const options = await approvalOptions(user.id, created.id);
  return "error" in options ? options : { mandateId: created.id, options };
}

/** The passkey's answer: the approval signed, the order placed, and the payment page to go to. */
export async function placeOrderAction(messageId: string, mandateId: string, response: AuthenticationResponseJSON): Promise<{ paymentUrl: string; orderId: string } | Fail> {
  const own = await ownDraft(messageId);
  if (!own || !z.uuid().safeParse(mandateId).success) return { error: "Not found." };
  const { user, agent, draft, threadId } = own;
  if (draft.status !== "draft") return { error: "This order was already placed or cancelled." };
  const approved = await approveMandate(user.id, mandateId, response);
  if (!approved.ok) return { error: approved.reason };
  // The order belongs to the topic it was ordered in: Stripe sends them back there, and the topic follows the order.
  const db = adminClient();
  const { data: topic } = threadId ? await db.from("agent_threads").select("id, conversation_id").eq("id", threadId).eq("owner_id", user.id).eq("kind", "request").maybeSingle() : { data: null };
  const placed = await placeOrder({ userId: user.id, buyerAgentId: agent.id, mandateId, returnTo: topic ? `/chats/${topic.conversation_id}?t=${topic.id}` : undefined });
  if ("error" in placed) return placed;
  if (topic) await db.from("agent_threads").update({ order_id: placed.orderId, order_state: "order_paying", last_activity_at: new Date().toISOString() }).eq("id", topic.id);
  await setDraft(messageId, { ...draft, status: "placed", order_id: placed.orderId, payment_url: placed.paymentUrl });
  return placed;
}

export async function cancelDraftAction(messageId: string): Promise<{ error?: string }> {
  const own = await ownDraft(messageId);
  if (!own) return { error: "Not found." };
  if (own.draft.status !== "draft") return { error: "This order was already placed or cancelled." };
  await setDraft(messageId, { ...own.draft, status: "cancelled" });
  return {};
}

export type OrderCard = {
  side: "customer" | "business";
  /** The business ("@trattoria"). */
  business: string;
  status: string; way: "pickup" | "delivery"; at: string | null; accept_by: string | null;
  /** "Wed 2 Dec, 13:30" or "as soon as possible (around 19:30–19:45)", in the business's time zone. */
  at_label: string | null;
  /** The same, short, for now: "19:30–19:45" today, with the day another day. */
  times_label: string | null;
  /** Minutes the business added when accepting (0 if none). */
  later: number;
  /** For the business, before accepting: "need more time?" (up to 15 minutes is just announced; more, the customer is asked). */
  later_options: { minutes: number; label: string; ask: boolean }[];
  /** A later time the business proposed, waiting for the customer's OK (until accept_by). */
  proposed: { label: string; later: number } | null;
  /** A delivery on its way: arriving around ("19:52"), if the business said. */
  eta_label: string | null;
  /** A delivery's courier: own staff or a service, and where to track it (with its site, so customers see where the link goes). */
  courier: { own: boolean; name: string; tracking_url: string | null; tracking_site: string | null } | null;
  /** For the business: the job offered to its courier partner, and how long they have left to answer. */
  job: { partner: string; status: string; answer_by: string } | null;
  /** For the business: new orders take longer for a while (busy mode). */
  busy: { extra: number; until: string } | null;
  currency: string; total: number; lines: { title: string; quantity: number; amount: number }[];
  /** It was paid (so a closed order is refunded); refunded once the refund went through. */
  paid: boolean; refunded: boolean; reason: string | null; name: string | null;
  /** The business, while the order is open (and for 90 days): where to deliver and a number to call. */
  delivery: { district: string | null; address: string | null; phone: string | null; instructions: string | null; removed: boolean } | null;
  offers: boolean;
  /** For the business: new orders paused until (null when taking them). */
  paused_until: string | null;
};

/**
 * An order card in My Agent, live: where the order stands, and what this side can do. Only for the
 * person who placed it, or the business it's for.
 */
export async function orderCardAction(orderId: string): Promise<OrderCard | Fail> {
  const { user, agent } = await requireAgent();
  if (!z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const order = await getOrder(orderId);
  const side = order?.business_agent_id === agent.id ? "business" : order?.buyer_user_id === user.id ? "customer" : null;
  if (!order || !side) return { error: "Not found." };
  const delivery = order.fulfilment.type === "delivery";
  const a = order.shared.address;
  const offers = side === "business" && order.buyer_user_id
    ? Boolean((await adminClient().from("marketing_consents").select("user_id").eq("user_id", order.buyer_user_id).eq("business_agent_id", order.business_agent_id).maybeSingle()).data)
    : false;
  const settings = await orderingOf(order.business_agent_id);
  const tz = settings.timezone;
  const now = new Date();
  const when = whenOf(order.fulfilment);
  const proposed = order.status === "time_proposed" ? whenOf(order.fulfilment.proposed ?? {}) : null;
  const { data: seller } = await adminClient().from("agents").select("handle").eq("id", order.business_agent_id).maybeSingle();
  return {
    side, business: seller ? `@${seller.handle}` : "", status: order.status, way: delivery ? "delivery" : "pickup", at: order.fulfilment.at ?? null, accept_by: order.accept_by,
    at_label: when ? whenLabel(when, tz) : null,
    times_label: when ? timesLabel(when, tz, now) : null,
    later: order.fulfilment.later ?? 0,
    later_options: side === "business" && order.status === "paid" && when ? LATER_CHOICES.map((minutes) => ({ minutes, label: timesLabel(later(when, minutes), tz, now), ask: minutes > SMALL_DELAY_MINUTES })) : [],
    proposed: proposed ? { label: timesLabel(proposed, tz, now), later: proposed.later ?? 0 } : null,
    eta_label: order.fulfilment.eta ? new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(order.fulfilment.eta)) : null,
    busy: side === "business" ? settings.busy : null,
    job: side === "business" && order.fulfilment.job ? { partner: (await adminClient().from("agents").select("display_name").eq("id", order.fulfilment.job.partner_id).maybeSingle()).data?.display_name ?? "Your courier partner", status: order.fulfilment.job.status, answer_by: order.fulfilment.job.answer_by } : null,
    courier: order.fulfilment.courier ? { own: order.fulfilment.courier.own, name: order.fulfilment.courier.name, tracking_url: order.fulfilment.courier.tracking_url ?? null, tracking_site: order.fulfilment.courier.tracking_url ? siteOf(order.fulfilment.courier.tracking_url) : null } : null,
    currency: order.currency, total: order.total_amount, lines: order.lines.map((l) => ({ title: l.title, quantity: l.quantity, amount: l.unit_amount * l.quantity })),
    paid: Boolean(order.payment_intent_id), refunded: Boolean(order.refunded_at), reason: order.reason, name: order.shared.name ?? null,
    delivery: delivery ? { district: order.fulfilment.district ?? null, address: a ? addressLine(a) : null, phone: order.shared.phone ?? null, instructions: a?.instructions || null, removed: Boolean(order.personal_removed_at) } : null,
    offers,
    paused_until: side === "business" ? settings.paused_until : null,
  };
}
