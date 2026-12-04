import "server-only";
import webpush from "web-push";
import { adminClient } from "@/lib/supabase/admin";
import { env } from "@/lib/env";

/**
 * Web Push: alerts on a person's phone or computer, even with AGENTME closed (the devices they turned
 * alerts on for). Used for what can't wait, like a new order to accept. Off until the keys are set
 * (NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY). The message is encrypted for the device; the
 * browser's push service only passes it on.
 */
export type PushMessage = { title: string; body: string; /** An app path to open ("/chats/…?t=…"). */ url?: string | null; /** Same tag: replaces the earlier alert. */ tag?: string };

export const pushConfigured = () => Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

let ready = false;
function setUp() {
  if (ready) return;
  // Who to contact about these alerts (push services ask): an https address or a mailto.
  const subject = process.env.VAPID_SUBJECT || (env.appUrl.startsWith("https://") ? env.appUrl : "mailto:alerts@example.com");
  webpush.setVapidDetails(subject, process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
  ready = true;
}

/** A device's subscription, as the browser gives it. */
export type DeviceSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

export function validSubscription(sub: unknown): DeviceSubscription | null {
  const s = sub as DeviceSubscription | null;
  if (!s || typeof s.endpoint !== "string" || typeof s.keys?.p256dh !== "string" || typeof s.keys?.auth !== "string") return null;
  if (!/^https:\/\//.test(s.endpoint) || s.endpoint.length > 1000 || s.keys.p256dh.length > 200 || s.keys.auth.length > 100) return null;
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}

export async function savePushSubscription(userId: string, sub: DeviceSubscription, device: string | null) {
  await adminClient().from("push_subscriptions").upsert({ user_id: userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, device: device?.slice(0, 120) ?? null }, { onConflict: "endpoint" });
}

export async function removePushSubscription(userId: string, endpoint: string) {
  await adminClient().from("push_subscriptions").delete().eq("user_id", userId).eq("endpoint", endpoint);
}

/** Send to every device these people turned alerts on for. Devices that have gone are forgotten. Never throws. */
export async function sendPush(userIds: string[], message: PushMessage, opts: { ttlSeconds?: number } = {}): Promise<number> {
  if (!pushConfigured() || !userIds.length) return 0;
  try {
    setUp();
    const db = adminClient();
    const { data } = await db.from("push_subscriptions").select("id, endpoint, p256dh, auth").in("user_id", [...new Set(userIds)]).limit(50);
    const payload = JSON.stringify({ title: message.title.slice(0, 80), body: message.body.slice(0, 240), url: message.url && message.url.startsWith("/") ? message.url : "/", tag: message.tag });
    let sent = 0;
    await Promise.all((data ?? []).map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: opts.ttlSeconds ?? 900, urgency: "high", timeout: 10_000 });
        sent++;
        await db.from("push_subscriptions").update({ last_used_at: new Date().toISOString() }).eq("id", s.id);
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        // Gone (unsubscribed, or the browser data was cleared): forget it.
        if (status === 404 || status === 410) await db.from("push_subscriptions").delete().eq("id", s.id);
        else console.error("push failed", status ?? "", error instanceof Error ? error.message : error);
      }
    }));
    return sent;
  } catch (error) {
    console.error("push failed", error instanceof Error ? error.message : error);
    return 0;
  }
}
