"use client";

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";
import { beginLinkAction, finishLinkAction } from "@/app/(auth)/device-actions";
import { deviceMessage, keepKey, newDeviceKey, signWith } from "./device-key";

/**
 * Makes this device your key, signed in already: a new device key, and Face ID (with a passkey you have, or
 * one made now: the first one, just after signing in with a password). Opening AGENTME then signs you in.
 */
export async function linkThisDevice(): Promise<"done" | "cancelled" | { error: string }> {
  const key = await newDeviceKey();
  if (!key) return { error: "This browser can't keep a key (a private window?). Try another browser." };
  const begun = await beginLinkAction();
  if ("error" in begun) return { error: begun.error };
  let response: AuthenticationResponseJSON | RegistrationResponseJSON;
  try {
    response = begun.kind === "authenticate"
      ? await startAuthentication({ optionsJSON: begun.options as PublicKeyCredentialRequestOptionsJSON })
      : await startRegistration({ optionsJSON: begun.options as PublicKeyCredentialCreationOptionsJSON });
  } catch {
    return "cancelled";
  }
  const signature = await signWith(key.privateKey, deviceMessage("link", begun.options.challenge));
  const result = await finishLinkAction({ challengeId: begun.challengeId, response, device: { jwk: key.jwk, signature, label: begun.label } });
  if ("error" in result) return { error: result.error };
  if (result.keyId) await keepKey(key, { keyId: result.keyId, userId: result.userId, handle: result.handle, name: result.name });
  return "done";
}
