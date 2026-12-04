import "server-only";
import { adminClient } from "@/lib/supabase/admin";

export type PartnerOption = { id: string; handle: string; display_name: string };

/** Businesses a business could pick as its courier partner: its accepted contacts that are businesses. */
export async function businessContacts(agentId: string): Promise<PartnerOption[]> {
  const db = adminClient();
  const { data: rows } = await db.from("contacts").select("requester_agent, addressee_agent").eq("status", "accepted")
    .or(`requester_agent.eq.${agentId},addressee_agent.eq.${agentId}`).limit(500);
  const ids = [...new Set((rows ?? []).map((c) => (c.requester_agent === agentId ? c.addressee_agent : c.requester_agent)))].filter((id) => id !== agentId);
  if (!ids.length) return [];
  const { data } = await db.from("agents").select("id, handle, display_name").in("id", ids).eq("type", "business").eq("guest", false).order("display_name").limit(200);
  return data ?? [];
}

/** Can this business use that one as its courier partner (still an accepted business contact)? */
export async function canPartner(agentId: string, partnerId: string): Promise<boolean> {
  return (await businessContacts(agentId)).some((b) => b.id === partnerId);
}
