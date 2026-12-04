"use server";

import { requireAgent } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { pushConfigured, removePushSubscription, savePushSubscription, sendPush, validSubscription } from "@/lib/push/server";

/** Alerts on this device (a phone or computer), for what can't wait: new orders, courier jobs, 5 minutes left. */
export async function saveDeviceAlertsAction(subscription: unknown, device: string | null): Promise<{ error?: string }> {
  const { user } = await requireAgent();
  if (!pushConfigured()) return { error: "Alerts aren't set up on this AGENTME yet." };
  const sub = validSubscription(subscription);
  if (!sub) return { error: "This browser gave an alert address we can't use." };
  await savePushSubscription(user.id, sub, typeof device === "string" ? device : null);
  return {};
}

export async function removeDeviceAlertsAction(endpoint: string): Promise<{ error?: string }> {
  const { user } = await requireAgent();
  if (typeof endpoint !== "string" || endpoint.length > 1000) return { error: "Not found." };
  await removePushSubscription(user.id, endpoint);
  return {};
}

/** "Send a test": to this person's devices, so they know what an alert looks and sounds like. */
export async function testDeviceAlertAction(): Promise<{ error?: string; sent?: number }> {
  const { user } = await requireAgent();
  if (!pushConfigured()) return { error: "Alerts aren't set up on this AGENTME yet." };
  const sent = await sendPush([user.id], { title: "AGENTME", body: "🔔 Alerts are on: new orders will show up here, even with AGENTME closed.", url: "/business", tag: "test" }, { ttlSeconds: 60 });
  return sent ? { sent } : { error: "No device got it. Turn alerts off and on again on this device." };
}

/** What's waiting for this person to act on, about orders (a new order to accept, a courier job): for the in-app alarm. */
export async function orderAlertsAction(): Promise<{ id: string; text: string; link: string | null }[]> {
  const { user } = await requireAgent();
  const { data } = await adminClient().from("notices").select("id, text, link").eq("user_id", user.id).eq("area", "business").eq("kind", "order")
    .eq("needs_action", true).is("resolved_at", null).order("created_at", { ascending: false }).limit(5);
  return data ?? [];
}
