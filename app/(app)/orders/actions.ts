"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAgent } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { orderingOf } from "@/lib/ordering/store";
import { startOfNextDay } from "@/lib/ordering/pickup";
import { acceptOrder, cancelOrder, confirmNewTime, declineOrder, markCollected, markReady } from "@/lib/orders/lifecycle";

/** The customer cancels before the business accepts (a paid order is refunded in full). */
export async function cancelOrderAction(orderId: string): Promise<{ error?: string }> {
  const { user } = await requireAgent();
  if (!z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const result = await cancelOrder(orderId, user.id);
  revalidatePath(`/orders/${orderId}`);
  return result;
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
 * The business (anyone working for it) moves an order on: accept (for the time planned, or `later`
 * minutes later), decline (refunded), ready, collected.
 */
export async function businessOrderAction(orderId: string, step: "accept" | "decline" | "ready" | "collected", reason = "", later = 0): Promise<{ error?: string }> {
  const { agent } = await requireAgent();
  if (agent.type !== "business" || !z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const result =
    step === "accept" ? await acceptOrder(orderId, agent.id, Number(later) || 0)
    : step === "decline" ? await declineOrder(orderId, agent.id, String(reason ?? ""))
    : step === "ready" ? await markReady(orderId, agent.id)
    : step === "collected" ? await markCollected(orderId, agent.id)
    : { error: "Not found." };
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/business");
  return result;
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
