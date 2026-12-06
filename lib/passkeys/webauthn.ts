import "server-only";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { adminClient } from "@/lib/supabase/admin";
import { env } from "@/lib/env";

/**
 * Passkeys (WebAuthn): a person proves it's them with Face ID, a fingerprint or their device PIN. The
 * device keeps the private key; AGENTME only stores the public key, and checks every signature.
 */
export function relyingParty() {
  const url = new URL(env.appUrl);
  return { rpID: url.hostname, rpName: "AGENTME", origin: url.origin };
}

const CHALLENGE_MS = 5 * 60_000;
export const MAX_PASSKEYS = 10;

export type PasskeyRow = { id: string; credential_id: string; public_key: string; counter: number; transports: string[]; name: string; created_at: string; last_used_at: string | null };

export async function passkeysOf(userId: string): Promise<PasskeyRow[]> {
  const { data } = await adminClient().from("passkeys").select("id, credential_id, public_key, counter, transports, name, created_at, last_used_at").eq("user_id", userId).order("created_at");
  return (data ?? []) as PasskeyRow[];
}

/** Step 1 of setting up a passkey: the options the browser needs, with a one-time challenge. */
export async function registrationOptions(userId: string, userName: string): Promise<PublicKeyCredentialCreationOptionsJSON | { error: string }> {
  const existing = await passkeysOf(userId);
  if (existing.length >= MAX_PASSKEYS) return { error: `You can have up to ${MAX_PASSKEYS} passkeys. Remove one first.` };
  const { rpID, rpName } = relyingParty();
  const options = await generateRegistrationOptions({
    rpName, rpID, userName, userDisplayName: userName,
    userID: isoBase64URL.toBuffer(isoBase64URL.fromUTF8String(userId)),
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: p.transports })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  await adminClient().from("webauthn_challenges").insert({ user_id: userId, purpose: "register", challenge: options.challenge, expires_at: new Date(Date.now() + CHALLENGE_MS).toISOString() });
  return options;
}

/** The newest unused, unexpired challenge of this kind (and for this mandate). */
async function openChallenge(userId: string, purpose: "register" | "approve", mandateId: string | null) {
  let query = adminClient().from("webauthn_challenges").select("id, challenge").eq("user_id", userId).eq("purpose", purpose).is("used_at", null).gt("expires_at", new Date().toISOString());
  query = mandateId ? query.eq("mandate_id", mandateId) : query.is("mandate_id", null);
  const { data } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data;
}
const spendChallenge = (id: string) => adminClient().from("webauthn_challenges").update({ used_at: new Date().toISOString() }).eq("id", id).is("used_at", null);

/** Step 2: the browser's answer is checked, and the passkey's public key kept. */
export async function registerPasskey(userId: string, response: RegistrationResponseJSON, name: string): Promise<{ error?: string }> {
  const open = await openChallenge(userId, "register", null);
  if (!open) return { error: "That took too long. Please try again." };
  const { rpID, origin } = relyingParty();
  let verified;
  try {
    verified = await verifyRegistrationResponse({ response, expectedChallenge: open.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
  } catch {
    return { error: "Your device's answer couldn't be checked. Please try again." };
  }
  if (!verified.verified || !verified.registrationInfo) return { error: "Your device's answer couldn't be checked. Please try again." };
  await spendChallenge(open.id);
  const { credential, credentialDeviceType, credentialBackedUp } = verified.registrationInfo;
  const { error } = await adminClient().from("passkeys").insert({
    user_id: userId, credential_id: credential.id, public_key: isoBase64URL.fromBuffer(credential.publicKey), counter: credential.counter,
    transports: credential.transports ?? [], name: name.trim().slice(0, 60) || "Passkey",
    // Whether it's backed up (synced by Apple, Google, Microsoft or a password manager): Settings → Devices says.
    device_type: credentialDeviceType, backed_up: credentialBackedUp,
  });
  if (error) return { error: error.code === "23505" ? "That passkey is already set up." : "Couldn't save your passkey. Please try again." };
  return {};
}

/** Options for signing one challenge with one of the person's passkeys (approving a mandate). */
export async function signingOptions(userId: string, challenge: string, mandateId: string): Promise<PublicKeyCredentialRequestOptionsJSON | { error: string }> {
  const keys = await passkeysOf(userId);
  if (!keys.length) return { error: "Set up a passkey first (Settings → Passkeys)." };
  const { rpID } = relyingParty();
  const options = await generateAuthenticationOptions({
    rpID, userVerification: "required",
    challenge: isoBase64URL.toBuffer(challenge),
    allowCredentials: keys.map((k) => ({ id: k.credential_id, transports: k.transports as never })),
  });
  await adminClient().from("webauthn_challenges").insert({ user_id: userId, purpose: "approve", challenge: options.challenge, mandate_id: mandateId, expires_at: new Date(Date.now() + CHALLENGE_MS).toISOString() });
  return options;
}

/**
 * Checks a passkey's signature over `challenge`, by one of this person's passkeys. `fresh`: it must
 * answer an open challenge (when it's first given); otherwise it's a later re-check of a stored one.
 */
export async function checkSignature(userId: string, response: AuthenticationResponseJSON, challenge: string, opts: { fresh: false } | { fresh: true; mandateId: string }): Promise<{ ok: true; credentialId: string } | { ok: false; reason: string }> {
  const key = (await passkeysOf(userId)).find((k) => k.credential_id === response.id);
  if (!key) return { ok: false, reason: "That passkey isn't one of yours." };
  let open: { id: string; challenge: string } | null = null;
  if (opts.fresh) {
    open = await openChallenge(userId, "approve", opts.mandateId);
    if (!open || open.challenge !== challenge) return { ok: false, reason: "That took too long. Please approve again." };
  }
  const { rpID, origin } = relyingParty();
  try {
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      // A later re-check doesn't move the counter on.
      credential: { id: key.credential_id, publicKey: isoBase64URL.toBuffer(key.public_key), counter: opts.fresh ? key.counter : 0, transports: key.transports as never },
    });
    if (!result.verified) return { ok: false, reason: "The signature doesn't match." };
    if (open) {
      await spendChallenge(open.id);
      await adminClient().from("passkeys").update({ counter: result.authenticationInfo.newCounter, last_used_at: new Date().toISOString() }).eq("id", key.id);
    }
    return { ok: true, credentialId: key.credential_id };
  } catch {
    return { ok: false, reason: "The signature doesn't match." };
  }
}
