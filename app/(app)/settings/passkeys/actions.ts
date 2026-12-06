"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { requireAgent } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { describeRetry, hit } from "@/lib/limits";
import { registerPasskey, registrationOptions } from "@/lib/passkeys/webauthn";
import { buildCartMandate } from "@/lib/mandates/cart";
import { firstFaceIdBlocked, needsFaceId } from "@/lib/signin/face-id";
import { demoAccount } from "@/lib/signin/passwords";
import { approvalOptions, approveMandate, checkMandate, createMandate, spendMandate } from "@/lib/mandates/store";

type Out = { error?: string };

/** Passkeys belong to the person signed in (not to a business they work for). */
async function person() {
  const { user, agent } = await requireAgent();
  if (agent.guest) throw new Error("Save your account first.");
  if (user.businessRole === "staff") throw new Error("Switch to your personal account to manage passkeys.");
  const limit = await hit("passkeyActionsPerUser", user.id);
  if (!limit.allowed) throw new Error(`Please wait ${describeRetry(limit.retryAfterSeconds)} and try again.`);
  return { user, agent };
}
const guard = async <T>(fn: () => Promise<T>): Promise<T | { error: string }> => {
  try {
    return await fn();
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Something went wrong. Please try again." };
  }
};

export async function passkeyOptionsAction(): Promise<PublicKeyCredentialCreationOptionsJSON | { error: string }> {
  return guard(async () => {
    const { user, agent } = await person();
    // A new passkey can sign in to your account: Face ID with one you already have first (within the last
    // few minutes); the very first one only just after signing in with your password.
    const need = (await needsFaceId()) ?? (await firstFaceIdBlocked());
    if (need) return need;
    return registrationOptions(user.id, `@${agent.handle}`);
  });
}

export async function savePasskeyAction(response: RegistrationResponseJSON, name: string): Promise<Out> {
  return guard(async () => {
    const { user } = await person();
    const need = (await needsFaceId()) ?? (await firstFaceIdBlocked());
    if (need) return need;
    const result = await registerPasskey(user.id, response, name);
    if (!result.error) revalidatePath("/settings/passkeys");
    return result;
  });
}

export async function removePasskeyAction(id: string): Promise<Out> {
  return guard(async () => {
    const { user } = await person();
    // An important change: Face ID first (within the last few minutes).
    const need = await needsFaceId();
    if (need) return need;
    if (!z.uuid().safeParse(id).success) return { error: "Not found." };
    // Passwords are retired (gone once Face ID is set up): without a passkey there'd be no way to set Face ID up
    // again. Only demo accounts, which keep their password on a development computer, may remove the last one.
    if (!demoAccount(user.signInEmail)) {
      const { count } = await adminClient().from("passkeys").select("id", { count: "exact", head: true }).eq("user_id", user.id);
      if ((count ?? 0) <= 1) return { error: "This is your only passkey. Add another one before removing it." };
    }
    await adminClient().from("passkeys").delete().eq("id", id).eq("user_id", user.id);
    revalidatePath("/settings/passkeys");
    return {};
  });
}

/** "Try it": approve a £0.00 test order with your passkey; it's checked as a real order would be, then used. */
export async function testApprovalOptionsAction(): Promise<{ mandateId: string; options: PublicKeyCredentialRequestOptionsJSON } | { error: string }> {
  return guard(async () => {
    const { user, agent } = await person();
    const mandate = buildCartMandate({
      orderId: crypto.randomUUID(), merchant: { agent_id: null, handle: "agentme", name: "AGENTME (test)" }, buyer: { agent_id: agent.id },
      currency: "GBP", lines: [{ product_id: "test", variant_id: "test", title: "Passkey check", quantity: 1, unit_amount: 0 }],
      fulfilment: { type: "test" }, shared: {}, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    });
    const created = await createMandate(user.id, mandate);
    if ("error" in created) return created;
    const options = await approvalOptions(user.id, created.id);
    return "error" in options ? options : { mandateId: created.id, options };
  });
}

export async function testApprovalAction(mandateId: string, response: AuthenticationResponseJSON): Promise<Out> {
  return guard(async () => {
    const { user, agent } = await person();
    if (!z.uuid().safeParse(mandateId).success) return { error: "Not found." };
    const approved = await approveMandate(user.id, mandateId, response);
    if (!approved.ok) return { error: approved.reason };
    const checked = await checkMandate(mandateId, { merchantAgentId: null, buyerAgentId: agent.id, total: 0, currency: "GBP" });
    if (!checked.ok) return { error: checked.reason };
    if (!(await spendMandate(mandateId))) return { error: "This approval was already used." };
    revalidatePath("/settings/passkeys");
    return {};
  });
}
