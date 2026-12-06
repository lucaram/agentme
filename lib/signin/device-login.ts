import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { decodeJwt } from "jose";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient } from "@/lib/supabase/admin";
import { MAX_PASSKEYS, passkeysOf, relyingParty } from "@/lib/passkeys/webauthn";
import { DEVICE_LOGIN_DOMAIN } from "./emails";
import { DeviceJwk, deviceMessage, verifyDeviceSignature, type DevicePurpose } from "./device-crypto";

/**
 * Signing up and in without a password. Each device keeps its own key (it can't be copied out) and signs
 * a one-time challenge to sign in, silently. Behind it, a passkey (Face ID, a fingerprint, Windows Hello)
 * that the person's Apple, Google or Microsoft account keeps: it signs in a device whose key is gone,
 * and gives that device a new one. Every challenge works once, for one purpose, for a few minutes.
 */

const CHALLENGE_MS = 3 * 60_000;
/** Devices one account can be signed in on at once (the least recently used one makes way). */
export const MAX_DEVICE_KEYS = 20;

export type Err = { error: string };
export const TOO_SLOW = "That took too long. Please try again.";
export const NOT_CHECKED = "Your device's answer couldn't be checked. Please try again.";

/** What a device sends with a new key: the public half, its signature over the challenge, and a name. */
export type NewDevice = { jwk: unknown; signature: string; label: string };
const Uuid = z.uuid();
/** What a one-time challenge is for (auth_challenges.purpose). */
export type ChallengePurpose = "signup" | "device-login" | "passkey-login" | "link" | "device-request" | "approve-device" | "step-up" | "recovery-request" | "recovery-finish";

// ---------------------------------------------------------------- one-time challenges

export async function newChallenge(purpose: ChallengePurpose, opts: { challenge?: string; userId?: string; data?: Record<string, string> } = {}) {
  const db = adminClient();
  // Old ones go as new ones come.
  await db.from("auth_challenges").delete().lt("expires_at", new Date(Date.now() - 3_600_000).toISOString());
  const { data, error } = await db.from("auth_challenges").insert({
    purpose, challenge: opts.challenge ?? randomBytes(32).toString("base64url"), user_id: opts.userId ?? null, data: opts.data ?? {},
    expires_at: new Date(Date.now() + CHALLENGE_MS).toISOString(),
  }).select("id, challenge").single();
  if (error || !data) throw new Error("challenge unavailable");
  return data;
}

/** Uses a challenge up: only an unused, unexpired one for this purpose (and person). Atomic, so it works once. */
export async function spendChallenge(id: unknown, purpose: ChallengePurpose, userId: string | null = null) {
  if (!Uuid.safeParse(id).success) return null;
  const now = new Date().toISOString();
  let query = adminClient().from("auth_challenges").update({ used_at: now }).eq("id", String(id)).eq("purpose", purpose).is("used_at", null).gt("expires_at", now);
  query = userId ? query.eq("user_id", userId) : query.is("user_id", null);
  const { data } = await query.select("challenge, data").maybeSingle();
  return data as { challenge: string; data: Record<string, string> } | null;
}

// ---------------------------------------------------------------- device keys

/** A new device key is only taken with its own signature over this challenge (it really holds the private half). */
export function checkNewDevice(device: NewDevice | undefined, purpose: DevicePurpose, challenge: string): { jwk: DeviceJwk; label: string } | Err {
  const jwk = DeviceJwk.safeParse(device?.jwk);
  if (!jwk.success || !verifyDeviceSignature(jwk.data, deviceMessage(purpose, relyingParty().origin, challenge), String(device?.signature ?? ""))) return { error: NOT_CHECKED };
  return { jwk: jwk.data, label: String(device?.label ?? "").trim().slice(0, 60) || "This device" };
}

export async function saveDeviceKey(userId: string, device: { jwk: DeviceJwk; label: string }): Promise<{ keyId: string } | Err> {
  const db = adminClient();
  const { data: active } = await db.from("device_keys").select("id").eq("user_id", userId).is("revoked_at", null).order("last_used_at", { ascending: true, nullsFirst: true });
  // At the limit, the device used least recently makes way (it can sign in again with the passkey).
  const over = (active ?? []).slice(0, Math.max(0, (active ?? []).length - MAX_DEVICE_KEYS + 1)).map((k) => k.id);
  if (over.length) await db.from("device_keys").update({ revoked_at: new Date().toISOString() }).in("id", over);
  const { data, error } = await db.from("device_keys").insert({ user_id: userId, public_key: device.jwk, label: device.label, last_used_at: new Date().toISOString() }).select("id").single();
  return error || !data ? { error: "Couldn't save this device. Please try again." } : { keyId: data.id };
}

/** Logging out forgets the device: its key stops working (only one of this person's own keys). */
export async function revokeDeviceKey(userId: string, keyId: unknown): Promise<boolean> {
  if (!Uuid.safeParse(keyId).success) return false;
  const { data } = await adminClient().from("device_keys").update({ revoked_at: new Date().toISOString() }).eq("id", String(keyId)).eq("user_id", userId).is("revoked_at", null).select("id");
  return Boolean(data?.length);
}

// ---------------------------------------------------------------- signing up

/** Step 1: the passkey the browser should make, for an account that doesn't exist yet (its id is chosen now). */
export async function beginSignup(): Promise<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON }> {
  const userId = randomUUID();
  const { rpID, rpName } = relyingParty();
  const options = await generateRegistrationOptions({
    rpName, rpID, userName: "AGENTME", userDisplayName: "AGENTME",
    userID: isoBase64URL.toBuffer(isoBase64URL.fromUTF8String(userId)),
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  const challenge = await newChallenge("signup", { challenge: options.challenge, data: { userId } });
  return { challengeId: challenge.id, options };
}

/** Step 2: the passkey and this device's key are checked, then the account is made (no email, no password). */
export async function finishSignup(input: { challengeId: unknown; registration: RegistrationResponseJSON; device: NewDevice }): Promise<{ userId: string; keyId: string } | Err> {
  const open = await spendChallenge(input.challengeId, "signup");
  const userId = open?.data?.userId;
  if (!open || !Uuid.safeParse(userId).success) return { error: TOO_SLOW };
  const device = checkNewDevice(input.device, "signup", open.challenge);
  if ("error" in device) return device;
  const { rpID, origin } = relyingParty();
  let info;
  try {
    const verified = await verifyRegistrationResponse({ response: input.registration, expectedChallenge: open.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    info = verified.verified ? verified.registrationInfo : undefined;
  } catch { /* checked below */ }
  if (!info) return { error: NOT_CHECKED };
  const db = adminClient();
  // An address only the server knows, never shown or sent to (the account has no email until they add one).
  const { error } = await db.auth.admin.createUser({ id: userId, email: `${userId}@${DEVICE_LOGIN_DOMAIN}`, email_confirm: true, user_metadata: { login: "device" } });
  if (error) return { error: "Couldn't create your account. Please try again." };
  const { credential } = info;
  const { error: passkeyError } = await db.from("passkeys").insert({
    user_id: userId!, credential_id: credential.id, public_key: isoBase64URL.fromBuffer(credential.publicKey), counter: credential.counter,
    transports: credential.transports ?? [], name: `Sign-in · ${device.label}`.slice(0, 60), device_type: info.credentialDeviceType, backed_up: info.credentialBackedUp,
  });
  const saved = passkeyError ? null : await saveDeviceKey(userId!, device);
  if (!saved || "error" in saved) {
    // Half an account is no account: it goes, and they can try again.
    await db.auth.admin.deleteUser(userId!);
    return { error: "Couldn't create your account. Please try again." };
  }
  return { userId: userId!, keyId: saved.keyId };
}

// ---------------------------------------------------------------- signing in with this device's key

export async function deviceChallenge(): Promise<{ challengeId: string; challenge: string }> {
  const challenge = await newChallenge("device-login");
  return { challengeId: challenge.id, challenge: challenge.challenge };
}

/** The device signed the challenge with its key: whose account is it? `forget`: the key is no longer linked. */
export async function deviceLogin(input: { keyId: unknown; challengeId: unknown; signature: unknown }): Promise<{ userId: string } | (Err & { forget?: boolean })> {
  const open = await spendChallenge(input.challengeId, "device-login");
  if (!open) return { error: TOO_SLOW };
  if (!Uuid.safeParse(input.keyId).success) return { error: "This device isn't signed in to an account any more.", forget: true };
  const db = adminClient();
  const { data: key } = await db.from("device_keys").select("id, user_id, public_key").eq("id", String(input.keyId)).is("revoked_at", null).maybeSingle();
  const jwk = DeviceJwk.safeParse(key?.public_key);
  if (!key || !jwk.success) return { error: "This device isn't signed in to an account any more.", forget: true };
  if (!verifyDeviceSignature(jwk.data, deviceMessage("device-login", relyingParty().origin, open.challenge), String(input.signature ?? ""))) return { error: NOT_CHECKED };
  await db.from("device_keys").update({ last_used_at: new Date().toISOString() }).eq("id", key.id);
  return { userId: key.user_id };
}

// ---------------------------------------------------------------- signing in with a passkey

/** Any of your passkeys for AGENTME (the device shows the ones it has: "Continue as Luca"). */
export async function beginPasskeyLogin(): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
  const options = await generateAuthenticationOptions({ rpID: relyingParty().rpID, userVerification: "required" });
  const challenge = await newChallenge("passkey-login", { challenge: options.challenge });
  return { challengeId: challenge.id, options };
}

/** Checks the passkey against the challenge; this device gets a key of its own for silent sign-ins after. */
export async function finishPasskeyLogin(input: { challengeId: unknown; response: AuthenticationResponseJSON; device?: NewDevice }): Promise<{ userId: string; keyId: string | null } | Err> {
  const open = await spendChallenge(input.challengeId, "passkey-login");
  if (!open) return { error: TOO_SLOW };
  const checked = await checkPasskey(null, input.response, open.challenge);
  if ("error" in checked) return checked;
  const device = input.device ? checkNewDevice(input.device, "passkey-login", open.challenge) : null;
  const saved = device && !("error" in device) ? await saveDeviceKey(checked.userId, device) : null;
  return { userId: checked.userId, keyId: saved && "keyId" in saved ? saved.keyId : null };
}

/** One of the person's passkeys signed this challenge (any person's, when `userId` is null). */
async function checkPasskey(userId: string | null, response: AuthenticationResponseJSON, challenge: string): Promise<{ userId: string } | Err> {
  const db = adminClient();
  const { data: key } = await db.from("passkeys").select("id, user_id, credential_id, public_key, counter, transports").eq("credential_id", String(response?.id ?? "")).maybeSingle();
  if (!key || (userId && key.user_id !== userId)) return { error: "This passkey isn't linked to an AGENTME account." };
  const { rpID, origin } = relyingParty();
  try {
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id: key.credential_id, publicKey: isoBase64URL.toBuffer(key.public_key), counter: key.counter, transports: key.transports as never },
    });
    if (!result.verified) return { error: NOT_CHECKED };
    await db.from("passkeys").update({ counter: result.authenticationInfo.newCounter, last_used_at: new Date().toISOString(), backed_up: result.authenticationInfo.credentialBackedUp }).eq("id", key.id);
    return { userId: key.user_id };
  } catch {
    return { error: NOT_CHECKED };
  }
}

// ---------------------------------------------------------------- making this device your key (signed in already)

/**
 * Face ID for someone signed in: with one of their passkeys if they have one, or by making one now.
 * The challenge is for one purpose (making this device your key, approving a new device) and this person.
 */
export async function beginFaceId(userId: string, userName: string, purpose: "link" | "approve-device", data: Record<string, string> = {}): Promise<{ challengeId: string; kind: "authenticate" | "register"; options: PublicKeyCredentialRequestOptionsJSON | PublicKeyCredentialCreationOptionsJSON }> {
  const { rpID, rpName } = relyingParty();
  const passkeys = await passkeysOf(userId);
  const kind = passkeys.length ? "authenticate" : "register";
  const options = passkeys.length
    ? await generateAuthenticationOptions({ rpID, userVerification: "required", allowCredentials: passkeys.map((p) => ({ id: p.credential_id, transports: p.transports as never })) })
    : await generateRegistrationOptions({
        rpName, rpID, userName, userDisplayName: userName, userID: isoBase64URL.toBuffer(isoBase64URL.fromUTF8String(userId)),
        attestationType: "none", authenticatorSelection: { residentKey: "required", userVerification: "required" },
      });
  const challenge = await newChallenge(purpose, { userId, challenge: options.challenge, data: { ...data, kind } });
  return { challengeId: challenge.id, kind, options };
}

/** Checks that Face ID answer against its (already spent) challenge; a new passkey is kept. */
export async function checkFaceId(userId: string, kind: string | undefined, response: AuthenticationResponseJSON | RegistrationResponseJSON, challenge: string, deviceName: string): Promise<{ ok: true } | Err> {
  if (kind !== "register") {
    const checked = await checkPasskey(userId, response as AuthenticationResponseJSON, challenge);
    return "error" in checked ? checked : { ok: true };
  }
  if ((await passkeysOf(userId)).length >= MAX_PASSKEYS) return { error: `You can have up to ${MAX_PASSKEYS} passkeys.` };
  const { rpID, origin } = relyingParty();
  let info;
  try {
    const verified = await verifyRegistrationResponse({ response: response as RegistrationResponseJSON, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    info = verified.verified ? verified.registrationInfo : undefined;
  } catch { /* checked below */ }
  if (!info) return { error: NOT_CHECKED };
  const { credential } = info;
  const { error } = await adminClient().from("passkeys").insert({
    user_id: userId, credential_id: credential.id, public_key: isoBase64URL.fromBuffer(credential.publicKey), counter: credential.counter,
    transports: credential.transports ?? [], name: `Sign-in · ${deviceName}`.slice(0, 60), device_type: info.credentialDeviceType, backed_up: info.credentialBackedUp,
  });
  return error ? { error: error.code === "23505" ? "That passkey is already set up." : "Couldn't save your passkey. Please try again." } : { ok: true };
}

// ---------------------------------------------------------------- making this device your key (signed in already)

export const beginLink = (userId: string, userName: string) => beginFaceId(userId, userName, "link");

export async function finishLink(userId: string, input: { challengeId: unknown; response: AuthenticationResponseJSON | RegistrationResponseJSON; device: NewDevice }): Promise<{ keyId: string } | Err> {
  const open = await spendChallenge(input.challengeId, "link", userId);
  if (!open) return { error: TOO_SLOW };
  const device = checkNewDevice(input.device, "link", open.challenge);
  if ("error" in device) return device;
  const faceId = await checkFaceId(userId, open.data?.kind, input.response, open.challenge, device.label);
  if ("error" in faceId) return faceId;
  return saveDeviceKey(userId, device);
}

// ---------------------------------------------------------------- the session

/**
 * Signs in someone whose device key or passkey was just checked: Supabase issues a one-time sign-in token
 * for the account (nothing is emailed) and `client` exchanges it for a session (cookies, on the server).
 * Only for confirmed emails: signing in this way would otherwise confirm an email nobody has proved.
 */
export async function startSession(userId: string, client: { auth: SupabaseClient["auth"] }): Promise<{ ok: true; sessionId: string | null; accessToken: string | null } | Err> {
  const db = adminClient();
  const { data } = await db.auth.admin.getUserById(userId);
  const user = data?.user;
  if (!user?.email || user.is_anonymous) return { error: "This account can't sign in this way yet. If you signed up with an email and password, use them once more." };
  if (!user.email_confirmed_at) return { error: "Confirm your email first, then try again." };
  const { data: link, error } = await db.auth.admin.generateLink({ type: "magiclink", email: user.email });
  if (error || !link?.properties?.hashed_token) return { error: "Couldn't sign you in. Please try again." };
  const { data: session, error: verifyError } = await client.auth.verifyOtp({ type: "magiclink", token_hash: link.properties.hashed_token });
  if (verifyError || session.user?.id !== userId) return { error: "Couldn't sign you in. Please try again." };
  // Which session this is (Face ID checks and the app lock are per session).
  const sessionId = session.session ? decodeJwt(session.session.access_token).session_id : null;
  return { ok: true, sessionId: typeof sessionId === "string" ? sessionId : null, accessToken: session.session?.access_token ?? null };
}
