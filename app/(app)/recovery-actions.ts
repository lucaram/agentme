"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { describeRetry, hit } from "@/lib/limits";
import { passkeysOf } from "@/lib/passkeys/webauthn";
import { needsFaceId } from "@/lib/signin/face-id";
import { answerTrustedRequest, cancelRecovery, chooseTrustedPerson, giveRecoveryCode, refuseRecovery, removeTrustedPerson } from "@/lib/signin/recovery";

/**
 * Getting back in with a trusted person (lib/signin/recovery.ts), on devices you use: choosing yours (Face ID:
 * they can help someone into your account), answering when someone chose you, helping them back in (your Face
 * ID, then a code to read them), and stopping a recovery of your account that isn't you. Always the signed-in
 * person, never a business they're working as.
 */

type Err = { error: string };
const SET_UP_FACE_ID = "Set up Face ID on this device first (“Sign in faster on this device”).";
/** Vouching for someone: Face ID every time (within the last minute). */
const VOUCH_MS = 60_000;

async function person(): Promise<Err | { personId: string }> {
  const user = await requireUser();
  if (user.isAnonymous) return { error: "Save your account first." };
  const personId = user.actorId ?? user.id;
  const limit = await hit("deviceLinksPerUser", personId);
  return limit.allowed ? { personId } : { error: `Too many tries. Please wait ${describeRetry(limit.retryAfterSeconds)}.` };
}

/** Someone who can help you back in: an important change (Face ID), so you need Face ID set up. */
export async function chooseTrustedPersonAction(helperUserId: string) {
  const who = await person();
  if ("error" in who) return who;
  if (!(await passkeysOf(who.personId)).length) return { error: SET_UP_FACE_ID };
  const need = await needsFaceId();
  if (need) return need;
  const result = await chooseTrustedPerson(who.personId, helperUserId);
  revalidatePath("/settings");
  return result;
}

/** Also an important change (Face ID): otherwise whoever has a lost device open could take your way back in away. */
export async function removeTrustedPersonAction(id: string) {
  const who = await person();
  if ("error" in who) return who;
  const need = await needsFaceId();
  if (need) return need;
  await removeTrustedPerson(who.personId, id);
  revalidatePath("/settings");
  return { ok: true };
}

/** Someone chose you: accept, decline, or (later) stop being their trusted person. */
export async function answerTrustedRequestAction(id: string, accept: boolean) {
  const who = await person();
  if ("error" in who) return who;
  const result = await answerTrustedRequest(who.personId, id, accept === true);
  revalidatePath("/settings");
  return result;
}

/** "Yes, it's them": your Face ID now, then the code to read them. */
export async function giveRecoveryCodeAction(recoveryId: string) {
  const who = await person();
  if ("error" in who) return who;
  if (!(await passkeysOf(who.personId)).length) return { error: `To help them, you need Face ID. ${SET_UP_FACE_ID}` };
  const need = await needsFaceId(VOUCH_MS);
  if (need) return need;
  return giveRecoveryCode(who.personId, recoveryId);
}

export async function refuseRecoveryAction(recoveryId: string): Promise<{ ok: true } | Err> {
  const who = await person();
  if ("error" in who) return who;
  await refuseRecovery(who.personId, recoveryId);
  return { ok: true };
}

/** It isn't you: it stops at once (no Face ID needed to stop someone). */
export async function cancelRecoveryAction(recoveryId: string): Promise<{ ok: true } | Err> {
  const who = await person();
  if ("error" in who) return who;
  const stopped = await cancelRecovery(who.personId, recoveryId);
  revalidatePath("/settings");
  return stopped ? { ok: true } : { error: "That recovery has already ended." };
}
