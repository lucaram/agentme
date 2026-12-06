"use client";

import { startAuthentication } from "@simplewebauthn/browser";
import { beginStepUpAction, finishStepUpAction } from "@/app/(app)/face-id-actions";

/** Face ID (or Windows Hello / a fingerprint) with one of your passkeys. True when confirmed. */
export async function confirmFaceId(): Promise<boolean> {
  const begun = await beginStepUpAction();
  if ("error" in begun) { window.alert(begun.error); return false; }
  let response;
  try {
    response = await startAuthentication({ optionsJSON: begun.options });
  } catch {
    return false; // cancelled
  }
  const done = await finishStepUpAction({ challengeId: begun.challengeId, response });
  if ("error" in done) { window.alert(done.error); return false; }
  return true;
}

/**
 * An important change: try it; if the server says Face ID is needed first, ask for it, then try once more.
 * (The server decides: within a few minutes of the last Face ID, it isn't asked again.)
 */
export async function withFaceId<T>(run: () => Promise<T>): Promise<T> {
  const first = await run();
  if (first && typeof first === "object" && "faceId" in first && (first as { faceId?: unknown }).faceId === true && (await confirmFaceId())) return run();
  return first;
}
