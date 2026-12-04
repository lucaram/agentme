import { getUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";

/**
 * What's waiting for the signed-in person to act on, about orders (a new order to accept, a courier
 * job, 5 minutes left): for the in-app alarm (components/alerts/OrderAlarm). A plain GET on purpose:
 * unlike a server action, it never holds up page changes, and a page change can cancel it cleanly.
 */
export async function GET() {
  const headers = { "Cache-Control": "private, no-store" };
  const user = await getUser();
  if (!user) return Response.json([], { status: 401, headers });
  const { data } = await adminClient().from("notices").select("id, text, link").eq("user_id", user.id).eq("area", "business").eq("kind", "order")
    .eq("needs_action", true).is("resolved_at", null).order("created_at", { ascending: false }).limit(5);
  return Response.json(data ?? [], { headers });
}
