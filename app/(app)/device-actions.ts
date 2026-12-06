"use server";

import { revalidatePath } from "next/cache";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { requireUser } from "@/lib/auth";
import { getAgentForUser } from "@/lib/data/agents";
import { describeRetry, hit } from "@/lib/limits";
import { beginApprove, denyRequest, finishApprove } from "@/lib/signin/device-requests";
import { revokeDeviceKey } from "@/lib/signin/device-login";
import { firstFaceIdBlocked, needsFaceId } from "@/lib/signin/face-id";
import { createClient } from "@/lib/supabase/server";

/**
 * On a device you already use: approving a new one (the number it shows, then Face ID), blocking it, and
 * removing devices (Settings → Devices). Always the signed-in person, never a business they're working as.
 */

type Err = { error: string };

async function person(): Promise<Err | { personId: string }> {
  const user = await requireUser();
  const personId = user.actorId ?? user.id;
  const limit = await hit("deviceLinksPerUser", personId);
  return limit.allowed ? { personId } : { error: `Too many tries. Please wait ${describeRetry(limit.retryAfterSeconds)}.` };
}

/** Approving asks for Face ID; on an account without it yet, setting it up here needs a fresh password sign-in. */
async function approver(): Promise<Err | { personId: string }> {
  const who = await person();
  if ("error" in who) return who;
  return (await firstFaceIdBlocked()) ?? who;
}

export async function beginApproveAction(requestId: string) {
  const who = await approver();
  if ("error" in who) return who;
  const agent = await getAgentForUser(who.personId);
  return beginApprove(who.personId, agent ? `@${agent.handle}` : "AGENTME", requestId);
}

export async function finishApproveAction(input: { challengeId: string; response: AuthenticationResponseJSON | RegistrationResponseJSON; number: string }) {
  const who = await approver();
  if ("error" in who) return who;
  const result = await finishApprove(who.personId, input);
  revalidatePath("/settings");
  return result;
}

export async function denyRequestAction(requestId: string): Promise<{ ok: true } | Err> {
  const who = await person();
  if ("error" in who) return who;
  await denyRequest(who.personId, requestId);
  return { ok: true };
}

/**
 * Settings → Devices: that device is signed out at once and can sign in again only with Face ID or your
 * approval. Its key stops working, and every other session of yours ends (sessions aren't tied to one
 * device), so it can't carry on with a session it already had. Your other devices sign straight back in
 * with their own keys; this one stays signed in.
 */
export async function removeDeviceAction(keyId: string): Promise<{ ok: true } | Err> {
  const who = await person();
  if ("error" in who) return who;
  const need = await needsFaceId();
  if (need) return need;
  if (!(await revokeDeviceKey(who.personId, keyId))) return { error: "That device was already removed." };
  await (await createClient()).auth.signOut({ scope: "others" });
  revalidatePath("/settings");
  return { ok: true };
}
