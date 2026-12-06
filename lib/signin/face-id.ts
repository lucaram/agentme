import "server-only";
import { z } from "zod";
import { generateAuthenticationOptions, type AuthenticationResponseJSON, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { adminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { passkeysOf, relyingParty } from "@/lib/passkeys/webauthn";
import { TOO_SLOW, checkFaceId, newChallenge, spendChallenge, type Err } from "./device-login";

/**
 * Face ID when it matters. Important changes (deleting the account, passkeys, removing a device, Stripe,
 * staff) need Face ID confirmed in this session within the last few minutes; the server says so, the
 * screen asks, then tries again. And the optional app lock: Face ID when you open AGENTME, and again after
 * 15 minutes away (while locked, the app's pages aren't sent at all).
 *
 * Accounts that haven't set up Face ID yet (email and password, until passwords are retired) aren't asked.
 */

/** How long one Face ID confirmation covers important changes. */
export const FACE_ID_WINDOW_MS = 5 * 60_000;
/** The app lock asks again after this long away. */
export const APP_LOCK_IDLE_MS = 15 * 60_000;
const Uuid = z.uuid();

export type FaceIdNeeded = { error: string; faceId: true };
const NEEDED: FaceIdNeeded = { error: "Confirm it's you with Face ID.", faceId: true };

/** This browser's session and whose it is (from the signed-in token). */
export async function currentSession(): Promise<{ sessionId: string; userId: string } | null> {
  const { data } = await (await createClient()).auth.getClaims();
  const claims = data?.claims as { session_id?: unknown; sub?: unknown } | undefined;
  return claims && Uuid.safeParse(claims.session_id).success && Uuid.safeParse(claims.sub).success ? { sessionId: String(claims.session_id), userId: String(claims.sub) } : null;
}

async function lastCheck(sessionId: string) {
  const { data } = await adminClient().from("face_id_checks").select("user_id, verified_at, active_at").eq("session_id", sessionId).maybeSingle();
  return data;
}

/** Face ID was just confirmed in this session (Face ID sign-in, unlocking, an important change). */
export async function recordFaceId(sessionId: string, userId: string) {
  const now = new Date().toISOString();
  await adminClient().from("face_id_checks").upsert({ session_id: sessionId, user_id: userId, verified_at: now, active_at: now }, { onConflict: "session_id" });
}

/**
 * Null when an important change may go ahead; otherwise "confirm with Face ID" (the screen asks, then retries).
 * `withinMs`: how recent the Face ID must be (vouching for someone asks every time: a minute).
 */
export async function needsFaceId(withinMs = FACE_ID_WINDOW_MS): Promise<FaceIdNeeded | null> {
  const session = await currentSession();
  if (!session) return { ...NEEDED, error: "Please sign in again." };
  if (!(await passkeysOf(session.userId)).length) return null;
  const check = await lastCheck(session.sessionId);
  const fresh = check && check.user_id === session.userId && Date.now() - Date.parse(check.verified_at) < withinMs;
  return fresh ? null : NEEDED;
}

/** The database checks it too (staff changes are database functions); its refusal becomes the same request. */
export const faceIdRefused = (message: string): FaceIdNeeded | null => (message === NEEDED.error ? NEEDED : null);

/** How soon after signing in with a password the first Face ID can be set up. */
export const FIRST_FACE_ID_WINDOW_MS = 10 * 60_000;
export const SIGN_IN_AGAIN = "To set up Face ID, log out and sign in again with your password first.";

/**
 * Setting up the first Face ID on an account that has none (email and password accounts): only just after
 * signing in with the password. Otherwise anyone who merely finds the account open (an unattended laptop, a
 * stolen session) could make their own passkey the one that guards it, and lock its owner out. With Face ID
 * already set up, that Face ID is asked instead (by the flow itself, or by needsFaceId).
 */
export async function firstFaceIdBlocked(): Promise<{ error: string } | null> {
  const { data } = await (await createClient()).auth.getClaims();
  const claims = data?.claims as { sub?: unknown; amr?: unknown } | undefined;
  if (!claims || !Uuid.safeParse(claims.sub).success) return { error: "Please sign in again." };
  if ((await passkeysOf(String(claims.sub))).length) return null;
  return passwordJustNow(claims.amr) ? null : { error: SIGN_IN_AGAIN };
}

/** The token's sign-in methods (Supabase keeps each with its time, across refreshes): a password, recently. */
function passwordJustNow(amr: unknown) {
  return Array.isArray(amr) && amr.some((entry: { method?: unknown; timestamp?: unknown } | null) =>
    entry?.method === "password" && typeof entry.timestamp === "number" && Date.now() - entry.timestamp * 1000 < FIRST_FACE_ID_WINDOW_MS);
}

/** Face ID with one of your passkeys, for this session. */
export async function beginStepUp(): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON } | Err> {
  const session = await currentSession();
  if (!session) return { error: "Please sign in again." };
  const passkeys = await passkeysOf(session.userId);
  if (!passkeys.length) return { error: "Set up Face ID first (Settings → Devices)." };
  const options = await generateAuthenticationOptions({ rpID: relyingParty().rpID, userVerification: "required", allowCredentials: passkeys.map((p) => ({ id: p.credential_id, transports: p.transports as never })) });
  const challenge = await newChallenge("step-up", { userId: session.userId, challenge: options.challenge, data: { sessionId: session.sessionId } });
  return { challengeId: challenge.id, options };
}

export async function finishStepUp(input: { challengeId: unknown; response: AuthenticationResponseJSON }): Promise<{ ok: true } | Err> {
  const session = await currentSession();
  if (!session) return { error: "Please sign in again." };
  const open = await spendChallenge(input.challengeId, "step-up", session.userId);
  // Only for the session that asked.
  if (!open || open.data?.sessionId !== session.sessionId) return { error: TOO_SLOW };
  const checked = await checkFaceId(session.userId, "authenticate", input.response, open.challenge, "");
  if ("error" in checked) return checked;
  await recordFaceId(session.sessionId, session.userId);
  return { ok: true };
}

// ---------------------------------------------------------------- the app lock

export async function appLockOn(userId: string): Promise<boolean> {
  const { data } = await adminClient().from("security_preferences").select("app_lock").eq("user_id", userId).maybeSingle();
  return Boolean(data?.app_lock);
}

/** Turning it on or off: Face ID first (and only for accounts with Face ID). */
export async function setAppLock(userId: string, on: boolean): Promise<{ ok: true } | Err | FaceIdNeeded> {
  if (on && !(await passkeysOf(userId)).length) return { error: "Set up Face ID on this device first." };
  const need = await needsFaceId();
  if (need) return need;
  const { error } = await adminClient().from("security_preferences").upsert({ user_id: userId, app_lock: on, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  return error ? { error: "Couldn't save that. Please try again." } : { ok: true };
}

/**
 * Is AGENTME locked in this session? Only with the app lock on: until Face ID in this session, and again
 * after 15 minutes away. While unlocked, each visit keeps it unlocked (noted at most once a minute).
 */
export async function appLocked(userId: string): Promise<boolean> {
  if (!(await appLockOn(userId))) return false;
  const session = await currentSession();
  if (!session || session.userId !== userId) return true;
  const check = await lastCheck(session.sessionId);
  if (!check || check.user_id !== userId || Date.now() - Date.parse(check.active_at) > APP_LOCK_IDLE_MS) return true;
  if (Date.now() - Date.parse(check.active_at) > 60_000) await adminClient().from("face_id_checks").update({ active_at: new Date().toISOString() }).eq("session_id", session.sessionId);
  return false;
}
