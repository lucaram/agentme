"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAgent } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { orderingOf } from "@/lib/ordering/store";
import { startOfNextDay } from "@/lib/ordering/pickup";
import { acceptOrder, applyCourierUpdate, cancelOrder, confirmNewTime, declineOrder, markCollected, markReady, setCourier } from "@/lib/orders/lifecycle";
import { getOrCreateMyAgentConversation } from "@/lib/data/chat";
import { asJson } from "@/lib/data/json";
import type { CourierProposal } from "@/lib/orders/courier-read";

/** How long busy mode lasts. */
const BUSY_FOR_MS = 60 * 60_000;

/** The customer cancels before the business accepts (a paid order is refunded in full). */
export async function cancelOrderAction(orderId: string): Promise<{ error?: string }> {
  const { user } = await requireAgent();
  if (!z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const result = await cancelOrder(orderId, user.id);
  revalidatePath(`/orders/${orderId}`);
  return result;
}

/**
 * What the agent read from a courier's message: "Yes, tell the customer" applies it (who's delivering,
 * the tracking link, the arrival time, picked up), "Not right" sets it aside. Once: claimed first.
 */
export async function courierReadAction(messageId: string, choice: "apply" | "dismiss"): Promise<{ error?: string }> {
  const { user } = await requireAgent();
  if (!z.uuid().safeParse(messageId).success || (choice !== "apply" && choice !== "dismiss")) return { error: "Not found." };
  const db = adminClient();
  const own = await getOrCreateMyAgentConversation(user.id);
  const { data: m } = await db.from("messages").select("id, conversation_id, sender_agent_id, metadata").eq("id", messageId).maybeSingle();
  const p = m?.metadata as CourierProposal | undefined;
  if (!m || m.conversation_id !== own.id || !m.sender_agent_id || p?.kind !== "courier_read") return { error: "Not found." };
  const status = choice === "apply" ? "applied" : "dismissed";
  const { data: claimed } = await db.from("messages").update({ metadata: asJson({ ...p, status }) }).eq("id", m.id).eq("metadata->>status", "proposed").select("id").maybeSingle();
  if (!claimed) return { error: "This was already answered." };
  if (choice === "apply") {
    const r = await applyCourierUpdate(p.order_id, m.sender_agent_id, { courier: p.courier, eta: p.eta, pickedUp: p.picked_up });
    if (r.error) { await db.from("messages").update({ metadata: asJson({ ...p, status: "proposed" }) }).eq("id", m.id); return r; }
  }
  revalidatePath("/chats", "layout");
  return {};
}

/** A courier partner's job: accept or decline it, picked up (arriving in about `minutes`), delivered. */
export async function jobAction(orderId: string, step: "accept" | "decline" | "picked_up" | "delivered", minutes = 0): Promise<{ error?: string }> {
  const { agent } = await requireAgent();
  if (agent.type !== "business" || !z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const jobs = await import("@/lib/orders/jobs");
  const result =
    step === "accept" || step === "decline" ? await jobs.answerJob(orderId, agent.id, step === "accept")
    : step === "picked_up" ? await jobs.jobPickedUp(orderId, agent.id, Number(minutes) || 0)
    : step === "delivered" ? await jobs.jobDelivered(orderId, agent.id)
    : { error: "Not found." };
  revalidatePath("/chats", "layout");
  return result;
}

/** The job card, for the courier it was offered to. */
export async function jobCardAction(orderId: string): Promise<import("@/lib/orders/jobs").JobCard | { error: string }> {
  const { agent } = await requireAgent();
  if (!z.uuid().safeParse(orderId).success) return { error: "Not found." };
  return (await (await import("@/lib/orders/jobs")).jobCard(orderId, agent.id)) ?? { error: "Not found." };
}

/** The customer OKs the business's later time: the order goes ahead for it. */
export async function confirmNewTimeAction(orderId: string): Promise<{ error?: string }> {
  const { user } = await requireAgent();
  if (!z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const result = await confirmNewTime(orderId, user.id);
  revalidatePath(`/orders/${orderId}`);
  return result;
}

/**
 * The business (anyone working for it) moves an order on: accept (for the time planned, or `minutes`
 * later), decline (refunded), ready (a delivery: out, arriving in about `minutes`), collected.
 */
export async function businessOrderAction(orderId: string, step: "accept" | "decline" | "ready" | "collected" | "courier", reason = "", minutes = 0, courier?: { own?: boolean; name?: string; tracking_url?: string }): Promise<{ error?: string }> {
  const { agent } = await requireAgent();
  if (agent.type !== "business" || !z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const result =
    step === "accept" ? await acceptOrder(orderId, agent.id, Number(minutes) || 0)
    : step === "decline" ? await declineOrder(orderId, agent.id, String(reason ?? ""))
    : step === "ready" ? await markReady(orderId, agent.id, Number(minutes) || 0, courier ? { own: Boolean(courier.own), name: String(courier.name ?? ""), tracking_url: String(courier.tracking_url ?? "") } : undefined)
    : step === "courier" ? await setCourier(orderId, agent.id, { own: Boolean(courier?.own), name: String(courier?.name ?? ""), tracking_url: String(courier?.tracking_url ?? "") })
    : step === "collected" ? await markCollected(orderId, agent.id)
    : { error: "Not found." };
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/business");
  return result;
}

/**
 * Busy: new orders take 15 or 30 minutes longer for the next hour ("as soon as possible" and the
 * earliest time both move), or back to normal. Anyone working for the business can.
 */
export async function busyOrdersAction(choice: "15" | "30" | "off"): Promise<{ error?: string; busy?: { extra: number; until: string } | null }> {
  const { agent } = await requireAgent();
  if (agent.type !== "business" || !["15", "30", "off"].includes(choice)) return { error: "Not found." };
  const settings = await orderingOf(agent.id);
  if (!settings.enabled) return { error: "You aren't taking orders." };
  const busy = choice === "off" ? null : { extra: Number(choice), until: new Date(Date.now() + BUSY_FOR_MS).toISOString() };
  await adminClient().from("business_ordering").update({ busy_extra_minutes: busy?.extra ?? 0, busy_until: busy?.until ?? null, updated_at: new Date().toISOString() }).eq("agent_id", agent.id);
  revalidatePath("/business");
  return { busy };
}

/**
 * Busy: pause new orders for 30 minutes, an hour or until tomorrow (orders already placed carry on), or
 * take them again now. Anyone working for the business can.
 */
export async function pauseOrdersAction(choice: "30" | "60" | "tomorrow" | "resume"): Promise<{ error?: string; until?: string | null }> {
  const { agent } = await requireAgent();
  if (agent.type !== "business") return { error: "Not found." };
  const settings = await orderingOf(agent.id);
  if (!settings.enabled) return { error: "You aren't taking orders." };
  const now = new Date();
  const until = choice === "resume" ? null
    : choice === "tomorrow" ? startOfNextDay(now, settings.timezone).toISOString()
    : choice === "30" || choice === "60" ? new Date(now.getTime() + Number(choice) * 60_000).toISOString()
    : undefined;
  if (until === undefined) return { error: "Not found." };
  await adminClient().from("business_ordering").update({ paused_until: until, updated_at: now.toISOString() }).eq("agent_id", agent.id);
  revalidatePath("/business");
  return { until };
}
