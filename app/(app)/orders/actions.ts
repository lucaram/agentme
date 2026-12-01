"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAgent } from "@/lib/auth";
import { acceptOrder, cancelOrder, declineOrder, markCollected, markReady } from "@/lib/orders/lifecycle";

/** The customer cancels before the business accepts (a paid order is refunded in full). */
export async function cancelOrderAction(orderId: string): Promise<{ error?: string }> {
  const { user } = await requireAgent();
  if (!z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const result = await cancelOrder(orderId, user.id);
  revalidatePath(`/orders/${orderId}`);
  return result;
}

/** The business (anyone working for it) moves an order on: accept, decline (refunded), ready, collected. */
export async function businessOrderAction(orderId: string, step: "accept" | "decline" | "ready" | "collected", reason = ""): Promise<{ error?: string }> {
  const { agent } = await requireAgent();
  if (agent.type !== "business" || !z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const result =
    step === "accept" ? await acceptOrder(orderId, agent.id)
    : step === "decline" ? await declineOrder(orderId, agent.id, String(reason ?? ""))
    : step === "ready" ? await markReady(orderId, agent.id)
    : step === "collected" ? await markCollected(orderId, agent.id)
    : { error: "Not found." };
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/business");
  return result;
}
