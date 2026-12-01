"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAgent } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { AddressInput } from "@/lib/ordering/delivery";
import { MAX_ADDRESSES, listAddresses } from "@/lib/ordering/buyer";

type Out = { error?: string };

/** Only a person's own account (not a business, not a guest) keeps addresses. */
async function person() {
  const { user, agent } = await requireAgent();
  if (agent.type !== "personal" || agent.guest) throw new Error("Not available");
  return user;
}

export async function addAddressAction(input: z.input<typeof AddressInput>): Promise<Out> {
  const user = await person();
  const parsed = AddressInput.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the address and try again." };
  const existing = await listAddresses(user.id);
  if (existing.length >= MAX_ADDRESSES) return { error: `You can keep up to ${MAX_ADDRESSES} addresses.` };
  const { error } = await adminClient().from("user_addresses").insert({ user_id: user.id, ...parsed.data, is_default: existing.length === 0 });
  if (error) return { error: "Couldn't save the address. Please try again." };
  revalidatePath("/settings/addresses");
  return {};
}

export async function removeAddressAction(id: string): Promise<Out> {
  const user = await person();
  if (!z.uuid().safeParse(id).success) return { error: "Not found." };
  const db = adminClient();
  const { data: gone } = await db.from("user_addresses").delete().eq("user_id", user.id).eq("id", id).select("is_default").maybeSingle();
  if (!gone) return { error: "Not found." };
  // The default went: the oldest one left becomes the default.
  if (gone.is_default) {
    const [next] = await listAddresses(user.id);
    if (next) await db.from("user_addresses").update({ is_default: true }).eq("id", next.id);
  }
  revalidatePath("/settings/addresses");
  return {};
}

export async function makeDefaultAddressAction(id: string): Promise<Out> {
  const user = await person();
  if (!z.uuid().safeParse(id).success) return { error: "Not found." };
  const db = adminClient();
  const { data: mine } = await db.from("user_addresses").select("id").eq("user_id", user.id).eq("id", id).maybeSingle();
  if (!mine) return { error: "Not found." };
  await db.from("user_addresses").update({ is_default: false }).eq("user_id", user.id).eq("is_default", true);
  await db.from("user_addresses").update({ is_default: true, updated_at: new Date().toISOString() }).eq("id", id);
  revalidatePath("/settings/addresses");
  return {};
}

/** Withdraw consent: that business may no longer send you offers. */
export async function stopOffersAction(businessAgentId: string): Promise<Out> {
  const user = await person();
  if (!z.uuid().safeParse(businessAgentId).success) return { error: "Not found." };
  await adminClient().from("marketing_consents").delete().eq("user_id", user.id).eq("business_agent_id", businessAgentId);
  revalidatePath("/settings/addresses");
  return {};
}
