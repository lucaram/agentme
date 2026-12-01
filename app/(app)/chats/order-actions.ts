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
import { deliveryLine, districtOf, sharedAddress } from "@/lib/ordering/delivery";
import { getAddress } from "@/lib/ordering/buyer";
import { placeOrder } from "@/lib/orders/lifecycle";
import type { OrderDraft } from "@/lib/ordering/agent-order";

type Fail = { error: string };

/** The order card in your own My Agent chat, still waiting for approval. */
async function ownDraft(messageId: string) {
  const { user, agent } = await requireAgent();
  if (!z.uuid().safeParse(messageId).success) return null;
  const own = await getOrCreateMyAgentConversation(user.id);
  const { data } = await adminClient().from("messages").select("id, conversation_id, sender_agent_id, metadata").eq("id", messageId).maybeSingle();
  const draft = data?.metadata as OrderDraft | undefined;
  if (!data || data.conversation_id !== own.id || data.sender_agent_id !== agent.id || draft?.kind !== "order_draft") return null;
  return { user, agent, draft };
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
  const way = draft.way === "delivery" ? "delivery" : "pickup";
  if (!(way === "delivery" ? s.delivery : s.pickup)) return { error: `@${draft.business.handle} doesn't do ${way === "delivery" ? "deliveries" : "pickups"} right now. Ask me again.` };
  const prices = new Map(catalog.products.flatMap((p) => p.variants.map((v) => [v.id, v.price.amount] as const)));
  const changed = draft.lines.find((l) => prices.get(l.variant_id) !== l.unit_amount);
  if (changed) return { error: `${changed.title} has changed or isn't available. Ask me again for an up-to-date order.` };
  const problem = pickupProblem(new Date(draft.at), timesFor(s, way), new Date(), way);
  if (problem) return { error: `${problem} Ask me again with a new time.` };

  // For a pickup, the business learns only the name to hand it over to; for a delivery, also where and a number to call.
  let shared: { name: string; phone?: string; address?: ReturnType<typeof sharedAddress>; offers?: boolean } = { name: draft.share_name };
  let fulfilment: { type: "pickup"; at: string } | { type: "delivery"; at: string; district: string } = { type: "pickup", at: draft.at };
  const lines = [...draft.lines];
  if (way === "delivery") {
    if (s.delivery_fee !== draft.delivery_fee) return { error: "The delivery fee has changed. Ask me again for an up-to-date order." };
    const addressId = choice.addressId ?? draft.address_id;
    const address = addressId && z.uuid().safeParse(addressId).success ? await getAddress(user.id, addressId) : null;
    if (!address) return { error: "Choose one of your addresses." };
    const district = districtOf(address.postcode);
    if (!district || !s.delivery_areas.includes(district)) return { error: `@${draft.business.handle} doesn't deliver to ${address.postcode}.` };
    shared = { ...shared, phone: address.phone, address: sharedAddress(address) };
    fulfilment = { type: "delivery", at: draft.at, district };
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
  const { user, agent, draft } = own;
  if (draft.status !== "draft") return { error: "This order was already placed or cancelled." };
  const approved = await approveMandate(user.id, mandateId, response);
  if (!approved.ok) return { error: approved.reason };
  const placed = await placeOrder({ userId: user.id, buyerAgentId: agent.id, mandateId });
  if ("error" in placed) return placed;
  await setDraft(messageId, { ...draft, status: "placed", order_id: placed.orderId });
  return placed;
}

export async function cancelDraftAction(messageId: string): Promise<{ error?: string }> {
  const own = await ownDraft(messageId);
  if (!own) return { error: "Not found." };
  if (own.draft.status !== "draft") return { error: "This order was already placed or cancelled." };
  await setDraft(messageId, { ...own.draft, status: "cancelled" });
  return {};
}
