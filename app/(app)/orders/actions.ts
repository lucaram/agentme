"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAgent } from "@/lib/auth";
import { cancelOrder } from "@/lib/orders/lifecycle";

/** The customer cancels before the business accepts (a paid order is refunded in full). */
export async function cancelOrderAction(orderId: string): Promise<{ error?: string }> {
  const { user } = await requireAgent();
  if (!z.uuid().safeParse(orderId).success) return { error: "Not found." };
  const result = await cancelOrder(orderId, user.id);
  revalidatePath(`/orders/${orderId}`);
  return result;
}
