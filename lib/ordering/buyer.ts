import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import type { Database } from "@/lib/database.types";

/** The person ordering: their private addresses, and whether their account has a verified phone. */
export type AddressRow = Database["public"]["Tables"]["user_addresses"]["Row"];
export const MAX_ADDRESSES = 10;

export async function listAddresses(userId: string): Promise<AddressRow[]> {
  const { data } = await adminClient().from("user_addresses").select("*").eq("user_id", userId).order("is_default", { ascending: false }).order("created_at");
  return data ?? [];
}

export async function getAddress(userId: string, id: string): Promise<AddressRow | null> {
  const { data } = await adminClient().from("user_addresses").select("*").eq("user_id", userId).eq("id", id).maybeSingle();
  return data;
}

/** Orders come only from accounts with a verified phone number (Settings → Privacy). */
export async function hasVerifiedPhone(agentId: string): Promise<boolean> {
  const { count } = await adminClient().from("agent_identifiers").select("agent_id", { count: "exact", head: true }).eq("agent_id", agentId).eq("kind", "phone");
  return Boolean(count);
}
