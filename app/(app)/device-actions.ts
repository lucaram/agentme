"use server";

import { revalidatePath } from "next/cache";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { requireUser } from "@/lib/auth";
import { getAgentForUser } from "@/lib/data/agents";
import { describeRetry, hit } from "@/lib/limits";
import { beginApprove, denyRequest, finishApprove } from "@/lib/signin/device-requests";
import { revokeDeviceKey } from "@/lib/signin/device-login";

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

export async function beginApproveAction(requestId: string) {
  const who = await person();
  if ("error" in who) return who;
  const agent = await getAgentForUser(who.personId);
  return beginApprove(who.personId, agent ? `@${agent.handle}` : "AGENTME", requestId);
}

export async function finishApproveAction(input: { challengeId: string; response: AuthenticationResponseJSON | RegistrationResponseJSON; number: string }) {
  const who = await person();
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

/** Settings → Devices: that device's key stops working (it signs in again only with Face ID or your approval). */
export async function removeDeviceAction(keyId: string): Promise<{ ok: true } | Err> {
  const who = await person();
  if ("error" in who) return who;
  if (!(await revokeDeviceKey(who.personId, keyId))) return { error: "That device was already removed." };
  revalidatePath("/settings");
  return { ok: true };
}
