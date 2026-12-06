"use server";

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import { requireUser } from "@/lib/auth";
import { getAgentForUser } from "@/lib/data/agents";
import { forgetPerson } from "@/lib/identities";
import { restoreIdentityAppearance } from "@/lib/appearance-server";
import { registerAccountEmail } from "@/lib/people/matching";
import { describeRetry, hit, type LimitName } from "@/lib/limits";
import { ipTrustFromEnv, trustedClientIp } from "@/lib/a2a/client-ip";
import { realEmail } from "@/lib/signin/emails";
import { deviceLabel } from "@/lib/signin/device-crypto";
import { rememberDeviceKey } from "@/lib/signin/device-cookie";
import { firstFaceIdBlocked, recordFaceId } from "@/lib/signin/face-id";
import {
  beginFaceId, beginLink, beginPasskeyLogin, beginSignup, deviceChallenge, deviceLogin, finishLink, finishPasskeyLogin, finishSignup, revokeDeviceKey, startSession, type NewDevice,
} from "@/lib/signin/device-login";
import { DEVICE_LOGIN_DOMAIN } from "@/lib/signin/emails";
import { claimDeviceRequest, createDeviceRequest, requestChallenge, requestStatus } from "@/lib/signin/device-requests";
import { beginFinishRecovery, enterRecoveryCode, finishRecovery, recoveryChallenge, recoveryStatus, startRecovery } from "@/lib/signin/recovery";

/**
 * Signing up and in without a password (see lib/signin/device-login.ts): each step is rate-limited,
 * checked, and only then does a session start. What comes back is what the browser keeps next to its
 * key: the key's id and whose account it is ("Continue as Luca").
 */

type Err = { error: string };
export type SignedIn = { keyId: string | null; userId: string; handle: string | null; name: string | null };

/** Per trusted address (when there is one) and for everyone together. */
async function allowed(perIp: LimitName, all: LimitName): Promise<Err | null> {
  const ip = trustedClientIp(await headers(), ipTrustFromEnv());
  const checks = [...(ip ? [hit(perIp, createHash("sha256").update(ip).digest("hex").slice(0, 32))] : []), hit(all, "all")];
  for (const result of await Promise.all(checks)) if (!result.allowed) return { error: `Too many tries. Please wait ${describeRetry(result.retryAfterSeconds)}.` };
  return null;
}

const thisDevice = async () => deviceLabel((await headers()).get("user-agent"));
/** A device is named by the server from what the browser reports, never by what it sends: the name is shown in
 *  approval prompts on someone's other devices, so it must not carry text of the requester's choosing. */
const namedHere = async (device: NewDevice): Promise<NewDevice> => ({ ...device, label: await thisDevice() });

/**
 * After any sign-in: a fresh person (no business switched into), their email matchable, their look restored.
 * `endOthers`: every other session of theirs ends (getting back in after losing their devices).
 */
async function signedIn(userId: string, keyId: string | null, withFaceId = false, endOthers = false): Promise<SignedIn | Err> {
  const started = await startSession(userId, await createClient());
  if ("error" in started) return started;
  if (endOthers) {
    const { error } = started.accessToken ? await adminClient().auth.admin.signOut(started.accessToken, "others") : { error: new Error("no access token") };
    if (error) console.error("ending other sessions failed", error.message);
  }
  // Signed in with Face ID: that counts for important changes and the app lock, for a few minutes.
  if (withFaceId && started.sessionId) await recordFaceId(started.sessionId, userId);
  await forgetPerson();
  const [agent, { data }] = await Promise.all([getAgentForUser(userId), adminClient().auth.admin.getUserById(userId)]);
  if (agent) await registerAccountEmail(agent.id, { email: realEmail(data.user?.email), emailConfirmed: Boolean(data.user?.email_confirmed_at) });
  await restoreIdentityAppearance();
  // Logging out later forgets this device (its key is revoked).
  if (keyId) await rememberDeviceKey(keyId);
  return { keyId, userId, handle: agent?.handle ?? null, name: agent?.display_name ?? null };
}

const failed = (e: unknown): Err => { console.error("sign-in step failed", e instanceof Error ? e.message : e); return { error: "Something went wrong. Please try again." }; };

// ---------------------------------------------------------------- sign up

export async function beginSignupAction() {
  const limited = await allowed("signupsPerIp", "signupsAll");
  if (limited) return limited;
  try { return { ...(await beginSignup()), label: await thisDevice() }; } catch (e) { return failed(e); }
}

export async function finishSignupAction(input: { challengeId: string; registration: RegistrationResponseJSON; device: NewDevice }): Promise<SignedIn | Err> {
  try {
    const made = await finishSignup({ ...input, device: await namedHere(input.device) });
    return "error" in made ? made : await signedIn(made.userId, made.keyId, true);
  } catch (e) { return failed(e); }
}

// ---------------------------------------------------------------- sign in with this device's key (silent)

export async function deviceChallengeAction() {
  const limited = await allowed("signInsPerIp", "signInsAll");
  if (limited) return limited;
  try { return await deviceChallenge(); } catch (e) { return failed(e); }
}

export async function deviceLoginAction(input: { keyId: string; challengeId: string; signature: string }): Promise<(SignedIn | (Err & { forget?: boolean }))> {
  const perKey = await hit("signInsPerDeviceKey", String(input?.keyId ?? "").slice(0, 64));
  if (!perKey.allowed) return { error: `Too many tries. Please wait ${describeRetry(perKey.retryAfterSeconds)}.` };
  try {
    const checked = await deviceLogin(input);
    return "error" in checked ? checked : await signedIn(checked.userId, String(input.keyId));
  } catch (e) { return failed(e); }
}

// ---------------------------------------------------------------- sign in with a passkey

export async function beginPasskeyLoginAction() {
  const limited = await allowed("signInsPerIp", "signInsAll");
  if (limited) return limited;
  try { return { ...(await beginPasskeyLogin()), label: await thisDevice() }; } catch (e) { return failed(e); }
}

export async function finishPasskeyLoginAction(input: { challengeId: string; response: AuthenticationResponseJSON; device?: NewDevice }): Promise<SignedIn | Err> {
  try {
    const checked = await finishPasskeyLogin({ ...input, device: input.device && (await namedHere(input.device)) });
    return "error" in checked ? checked : await signedIn(checked.userId, checked.keyId, true);
  } catch (e) { return failed(e); }
}

// ---------------------------------------------------------------- make this device your key (signed in)

/** The signed-in person (not a business they're working as): their key, their account. */
async function signedInPerson(): Promise<Err | { personId: string }> {
  const user = await requireUser();
  const personId = user.actorId ?? user.id;
  const limit = await hit("deviceLinksPerUser", personId);
  if (!limit.allowed) return { error: `Too many tries. Please wait ${describeRetry(limit.retryAfterSeconds)}.` };
  const { data } = await adminClient().auth.admin.getUserById(personId);
  if (!data.user || data.user.is_anonymous) return { error: "Save your account first." };
  if (!data.user.email_confirmed_at) return { error: "Confirm your email first, then try again." };
  return { personId };
}

export async function beginLinkAction() {
  const who = await signedInPerson();
  if ("error" in who) return who;
  // With Face ID already set up, this flow asks for it; the very first only just after a password sign-in.
  const first = await firstFaceIdBlocked();
  if (first) return first;
  try {
    const agent = await getAgentForUser(who.personId);
    return { ...(await beginLink(who.personId, agent ? `@${agent.handle}` : "AGENTME")), label: await thisDevice() };
  } catch (e) { return failed(e); }
}

export async function finishLinkAction(input: { challengeId: string; response: AuthenticationResponseJSON | RegistrationResponseJSON; device: NewDevice }): Promise<SignedIn | Err> {
  const who = await signedInPerson();
  if ("error" in who) return who;
  const first = await firstFaceIdBlocked();
  if (first) return first;
  try {
    const linked = await finishLink(who.personId, { ...input, device: await namedHere(input.device) });
    if ("error" in linked) return linked;
    await rememberDeviceKey(linked.keyId);
    const agent = await getAgentForUser(who.personId);
    return { keyId: linked.keyId, userId: who.personId, handle: agent?.handle ?? null, name: agent?.display_name ?? null };
  } catch (e) { return failed(e); }
}

// ---------------------------------------------------------------- sign in on a new device, approved from one you use

export async function requestChallengeAction() {
  const limited = await allowed("signInsPerIp", "signInsAll");
  if (limited) return limited;
  try { return { ...(await requestChallenge()), label: await thisDevice() }; } catch (e) { return failed(e); }
}

export async function createDeviceRequestAction(input: { handle: string; challengeId: string; device: NewDevice }) {
  const perAccount = await hit("deviceRequestsPerAccount", String(input?.handle ?? "").trim().replace(/^@/, "").toLowerCase().slice(0, 40));
  if (!perAccount.allowed) return { error: `Too many sign-in requests for this account. Please wait ${describeRetry(perAccount.retryAfterSeconds)}.` };
  try { return await createDeviceRequest({ ...input, device: await namedHere(input.device) }); } catch (e) { return failed(e); }
}

/** Waiting for approval (the request id is unguessable, and the status says nothing else). */
export async function deviceRequestStatusAction(requestId: string) {
  try { return { status: await requestStatus(requestId) }; } catch { return { status: "pending" as const }; }
}

export async function claimDeviceRequestAction(input: { requestId: string; signature: string }): Promise<SignedIn | Err> {
  try {
    const claimed = await claimDeviceRequest(input);
    return "error" in claimed ? claimed : await signedIn(claimed.userId, claimed.keyId);
  } catch (e) { return failed(e); }
}

// ---------------------------------------------------------------- a guest keeps their account, with Face ID

/**
 * The guest signed in here (their own guest agent): only they can save their own account. Usually an anonymous
 * account; sometimes a full one that joined a plan as a guest before choosing a name (it has Face ID already).
 */
async function signedInGuest(): Promise<Err | { userId: string; handle: string; anonymous: boolean }> {
  const user = await requireUser();
  const agent = await getAgentForUser(user.id);
  if (!agent?.guest || agent.owner_id !== user.id) return { error: "Your account is already saved." };
  const limit = await hit("deviceLinksPerUser", user.id);
  if (!limit.allowed) return { error: `Too many tries. Please wait ${describeRetry(limit.retryAfterSeconds)}.` };
  return { userId: user.id, handle: agent.handle, anonymous: user.isAnonymous };
}

export async function beginSaveGuestAction() {
  const who = await signedInGuest();
  if ("error" in who) return who;
  try { return { ...(await beginFaceId(who.userId, `@${who.handle}`, "link")), label: await thisDevice() }; } catch (e) { return failed(e); }
}

/** Face ID (a new passkey, or one they have) and this device's key; then the guest becomes an account like any made with Face ID. */
export async function finishSaveGuestAction(input: { challengeId: string; response: AuthenticationResponseJSON | RegistrationResponseJSON; device: NewDevice }): Promise<SignedIn | Err> {
  const who = await signedInGuest();
  if ("error" in who) return who;
  try {
    const db = adminClient();
    const { data: before } = await db.from("passkeys").select("id").eq("user_id", who.userId);
    const linked = await finishLink(who.userId, { ...input, device: await namedHere(input.device) });
    if ("error" in linked) return linked;
    if (who.anonymous) {
      // An address only the server knows (no email, no password), as when signing up with Face ID.
      const { error } = await db.auth.admin.updateUserById(who.userId, { email: `${who.userId}@${DEVICE_LOGIN_DOMAIN}`, email_confirm: true, user_metadata: { login: "device" } });
      if (error) {
        // Undone, so they can simply try again: the new passkey and this device's key.
        const kept = (before ?? []).map((p) => p.id);
        await db.from("passkeys").delete().eq("user_id", who.userId).not("id", "in", `(${kept.length ? kept.join(",") : "00000000-0000-0000-0000-000000000000"})`);
        await revokeDeviceKey(who.userId, linked.keyId);
        return { error: "Couldn't save your account. Please try again." };
      }
    }
    await db.from("agents").update({ guest: false }).eq("owner_id", who.userId).eq("guest", true);
    // A new session (the guest one says "anonymous"); the Face ID just now counts.
    return await signedIn(who.userId, linked.keyId, true);
  } catch (e) { return failed(e); }
}

// ---------------------------------------------------------------- every device lost: back in with a trusted person

export async function recoveryChallengeAction() {
  const limited = await allowed("signInsPerIp", "signInsAll");
  if (limited) return limited;
  try { return { ...(await recoveryChallenge()), label: await thisDevice() }; } catch (e) { return failed(e); }
}

export async function startRecoveryAction(input: { handle: string; challengeId: string; device: NewDevice }) {
  const perAccount = await hit("recoveriesPerAccount", String(input?.handle ?? "").trim().replace(/^@/, "").toLowerCase().slice(0, 40));
  if (!perAccount.allowed) return { error: `Too many recoveries for this account. Please wait ${describeRetry(perAccount.retryAfterSeconds)}.` };
  try { return await startRecovery({ ...input, device: await namedHere(input.device) }); } catch (e) { return failed(e); }
}

/** Where the recovery is (the id is unguessable; the answer says nothing else). Null: couldn't tell just now. */
export async function recoveryStatusAction(recoveryId: string) {
  try { return await recoveryStatus(recoveryId); } catch { return null; }
}

export async function enterRecoveryCodeAction(input: { recoveryId: string; code: string; signature: string }) {
  const limited = await allowed("signInsPerIp", "signInsAll");
  if (limited) return limited;
  try { return await enterRecoveryCode(input); } catch (e) { return failed(e); }
}

export async function beginFinishRecoveryAction(recoveryId: string) {
  const limited = await allowed("signInsPerIp", "signInsAll");
  if (limited) return limited;
  try { return await beginFinishRecovery(recoveryId); } catch (e) { return failed(e); }
}

/** Back in: this device's new Face ID counts, and every other session ends (the lost devices, whoever has them). */
export async function finishRecoveryAction(input: { challengeId: string; registration: RegistrationResponseJSON; signature: string }): Promise<SignedIn | Err> {
  try {
    const done = await finishRecovery(input);
    return "error" in done ? done : await signedIn(done.userId, done.keyId, true, true);
  } catch (e) { return failed(e); }
}
