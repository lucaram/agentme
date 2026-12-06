"use server";

import { revalidatePath } from "next/cache";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { requireUser } from "@/lib/auth";
import { describeRetry, hit } from "@/lib/limits";
import { beginStepUp, finishStepUp, needsFaceId, setAppLock } from "@/lib/signin/face-id";

/** Confirming with Face ID (for an important change, or to unlock AGENTME), and the app lock setting. */

export async function beginStepUpAction() {
  const user = await requireUser();
  const limit = await hit("passkeyActionsPerUser", user.actorId ?? user.id);
  if (!limit.allowed) return { error: `Too many tries. Please wait ${describeRetry(limit.retryAfterSeconds)}.` };
  return beginStepUp();
}

export async function finishStepUpAction(input: { challengeId: string; response: AuthenticationResponseJSON }) {
  await requireUser();
  return finishStepUp(input);
}

/** Before a form that does an important change: does it need Face ID first? */
export async function faceIdNeededAction(): Promise<boolean> {
  await requireUser();
  return Boolean(await needsFaceId());
}

export async function setAppLockAction(on: boolean) {
  const user = await requireUser();
  const result = await setAppLock(user.actorId ?? user.id, Boolean(on));
  revalidatePath("/settings");
  return result;
}
