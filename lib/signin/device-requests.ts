import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import { z } from "zod";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { adminClient } from "@/lib/supabase/admin";
import { relyingParty } from "@/lib/passkeys/webauthn";
import { DeviceJwk, deviceMessage, verifyDeviceSignature } from "./device-crypto";
import { NOT_CHECKED, TOO_SLOW, beginFaceId, checkFaceId, checkNewDevice, newChallenge, saveDeviceKey, spendChallenge, type Err, type NewDevice } from "./device-login";

/**
 * Signing in on a new device by approving it from one you already use (like WhatsApp linked devices):
 * the new device makes its own key and asks for your account by @address; it shows a 2-digit number;
 * on your phone you enter that number and confirm with Face ID; the new device then signs in.
 *
 * Someone typing your @address can't get in: they'd need you to enter the number on THEIR screen and
 * pass Face ID. One wrong number blocks the request (no guessing), requests expire in 5 minutes, and
 * only the device that made the request (its key) can collect the approval.
 */

const REQUEST_MS = 5 * 60_000;
/** After approval, the new device has this long to collect it. */
const CLAIM_MS = 5 * 60_000;
/** Requests waiting for one account at once. */
const MAX_PENDING = 3;
const Uuid = z.uuid();

export type DeviceRequestStatus = "pending" | "approved" | "denied" | "claimed" | "expired";
export type PendingRequest = { id: string; label: string; createdAt: string };

const bump = (userId: string) => adminClient().rpc("bump_device_requests", { p_user: userId });

/** The account an @address belongs to (personal accounts: they're the ones people sign in to). */
export async function accountOf(handle: unknown): Promise<string | null> {
  const clean = String(handle ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{3,30}$/.test(clean)) return null;
  const { data } = await adminClient().from("agents").select("owner_id").eq("handle", clean).eq("type", "personal").eq("guest", false).maybeSingle();
  return data?.owner_id ?? null;
}

// ---------------------------------------------------------------- on the new device

export async function requestChallenge() {
  const challenge = await newChallenge("device-request");
  return { challengeId: challenge.id, challenge: challenge.challenge };
}

/** The new device asks to sign in to @handle, with its own (proven) key. Returns the number it shows. */
export async function createDeviceRequest(input: { handle: unknown; challengeId: unknown; device: NewDevice }): Promise<{ requestId: string; number: string; claimNonce: string } | Err> {
  const open = await spendChallenge(input.challengeId, "device-request");
  if (!open) return { error: TOO_SLOW };
  const device = checkNewDevice(input.device, "device-request", open.challenge);
  if ("error" in device) return device;
  const userId = await accountOf(input.handle);
  if (!userId) return { error: "There's no AGENTME account with that @address." };
  const db = adminClient();
  // Approving needs Face ID on a device the person already uses.
  const { count: passkeys } = await db.from("passkeys").select("id", { count: "exact", head: true }).eq("user_id", userId);
  if (!passkeys) return { error: "This account hasn't set up Face ID yet, so it can't approve new devices. Sign in with your email and password once more instead." };
  const { count: waiting } = await db.from("device_requests").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("status", "pending").gt("expires_at", new Date().toISOString());
  if ((waiting ?? 0) >= MAX_PENDING) return { error: "Too many sign-in requests are waiting for this account. Please try again in a few minutes." };
  const number = String(randomInt(10, 100));
  const claimNonce = randomBytes(32).toString("base64url");
  const { data, error } = await db.from("device_requests").insert({
    user_id: userId, public_key: device.jwk, label: device.label, code: number, claim_nonce: claimNonce, expires_at: new Date(Date.now() + REQUEST_MS).toISOString(),
  }).select("id").single();
  if (error || !data) return { error: "Couldn't send the request. Please try again." };
  await bump(userId);
  return { requestId: data.id, number, claimNonce };
}

export async function requestStatus(requestId: unknown): Promise<DeviceRequestStatus> {
  if (!Uuid.safeParse(requestId).success) return "expired";
  const { data } = await adminClient().from("device_requests").select("status, expires_at").eq("id", String(requestId)).maybeSingle();
  if (!data) return "expired";
  if (data.status === "pending" && Date.parse(data.expires_at) <= Date.now()) return "expired";
  return data.status as DeviceRequestStatus;
}

/** The approved device collects its sign-in, signing with the key it asked with. Once. */
export async function claimDeviceRequest(input: { requestId: unknown; signature: unknown }): Promise<{ userId: string; keyId: string } | Err> {
  if (!Uuid.safeParse(input.requestId).success) return { error: TOO_SLOW };
  const db = adminClient();
  const { data: request } = await db.from("device_requests").select("id, user_id, public_key, label, claim_nonce, status, approved_at").eq("id", String(input.requestId)).maybeSingle();
  if (!request || request.status !== "approved" || !request.approved_at || Date.now() - Date.parse(request.approved_at) > CLAIM_MS) return { error: TOO_SLOW };
  const jwk = DeviceJwk.safeParse(request.public_key);
  if (!jwk.success || !verifyDeviceSignature(jwk.data, deviceMessage("device-claim", relyingParty().origin, request.claim_nonce), String(input.signature ?? ""))) return { error: NOT_CHECKED };
  // Atomic: only one claim ever succeeds.
  const { data: claimed } = await db.from("device_requests").update({ status: "claimed", claimed_at: new Date().toISOString() }).eq("id", request.id).eq("status", "approved").select("id").maybeSingle();
  if (!claimed) return { error: TOO_SLOW };
  await bump(request.user_id);
  const saved = await saveDeviceKey(request.user_id, { jwk: jwk.data, label: request.label });
  return "error" in saved ? saved : { userId: request.user_id, keyId: saved.keyId };
}

// ---------------------------------------------------------------- on the device you already use

export async function pendingRequests(userId: string): Promise<PendingRequest[]> {
  const { data } = await adminClient().from("device_requests").select("id, label, created_at").eq("user_id", userId).eq("status", "pending").gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(MAX_PENDING);
  return (data ?? []).map((r) => ({ id: r.id, label: r.label, createdAt: r.created_at }));
}

async function openRequest(userId: string, requestId: unknown) {
  if (!Uuid.safeParse(requestId).success) return null;
  const { data } = await adminClient().from("device_requests").select("id, code, label").eq("id", String(requestId)).eq("user_id", userId).eq("status", "pending").gt("expires_at", new Date().toISOString()).maybeSingle();
  return data;
}

/** Face ID for approving one of your requests. */
export async function beginApprove(userId: string, userName: string, requestId: unknown) {
  const request = await openRequest(userId, requestId);
  if (!request) return { error: "That request has expired." };
  return beginFaceId(userId, userName, "approve-device", { requestId: request.id });
}

/** The number you entered must be the one on the new device (one try), then Face ID. */
export async function finishApprove(userId: string, input: { challengeId: unknown; response: AuthenticationResponseJSON | RegistrationResponseJSON; number: unknown }): Promise<{ ok: true } | Err> {
  const open = await spendChallenge(input.challengeId, "approve-device", userId);
  if (!open) return { error: TOO_SLOW };
  const request = await openRequest(userId, open.data?.requestId);
  if (!request) return { error: "That request has expired." };
  if (String(input.number ?? "").trim() !== request.code) {
    // One wrong number blocks the request: nobody gets to guess.
    await denyRequest(userId, request.id);
    return { error: "That number doesn't match the one on the new device, so the request was blocked. If it was you, start again on the new device." };
  }
  const faceId = await checkFaceId(userId, open.data?.kind, input.response, open.challenge, request.label);
  if ("error" in faceId) return faceId;
  const { data } = await adminClient().from("device_requests").update({ status: "approved", approved_at: new Date().toISOString() }).eq("id", request.id).eq("status", "pending").select("id").maybeSingle();
  await bump(userId);
  return data ? { ok: true } : { error: "That request has expired." };
}

export async function denyRequest(userId: string, requestId: unknown): Promise<void> {
  if (!Uuid.safeParse(requestId).success) return;
  await adminClient().from("device_requests").update({ status: "denied" }).eq("id", String(requestId)).eq("user_id", userId).eq("status", "pending");
  await bump(userId);
}

// ---------------------------------------------------------------- Settings → Devices

export type DeviceRow = { id: string; label: string; createdAt: string; lastUsedAt: string | null };

export async function devicesOf(userId: string): Promise<DeviceRow[]> {
  const { data } = await adminClient().from("device_keys").select("id, label, created_at, last_used_at").eq("user_id", userId).is("revoked_at", null).order("last_used_at", { ascending: false, nullsFirst: false });
  return (data ?? []).map((d) => ({ id: d.id, label: d.label, createdAt: d.created_at, lastUsedAt: d.last_used_at }));
}
