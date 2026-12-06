import "server-only";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { generateRegistrationOptions, verifyRegistrationResponse, type PublicKeyCredentialCreationOptionsJSON, type RegistrationResponseJSON } from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { adminClient } from "@/lib/supabase/admin";
import { relyingParty } from "@/lib/passkeys/webauthn";
import { sendPush } from "@/lib/push/server";
import { tellOwner } from "@/lib/requests/notify";
import { DeviceJwk, deviceMessage, verifyDeviceSignature } from "./device-crypto";
import { NOT_CHECKED, TOO_SLOW, checkNewDevice, newChallenge, saveDeviceKey, spendChallenge, type Err, type NewDevice } from "./device-login";
import { accountOf } from "./device-requests";

/**
 * Getting back in after losing every device, with a trusted person (like Apple's Recovery Contacts).
 * You choose up to two of your contacts in advance, and they accept. On a new device you type your
 * @address; the device makes its own key. Your trusted person sees "Is Luca with you?", confirms with THEIR
 * Face ID and reads you a 6-digit code, which works only on that device (it signs with its key), for ten
 * minutes, five tries. Then a wait: 24 hours, or 7 days if you own a business. Meanwhile your devices are
 * told ("Not you? Cancel it"). After it, the new device sets up Face ID and becomes your device; every other
 * device is signed out.
 *
 * The other way back in needs nothing from here: a passkey that's backed up (Apple, Google, Microsoft or a
 * password manager) signs in on a new device straight away. Settings → Devices says whether yours is.
 */

export const MAX_TRUSTED = 2;
export const RECOVERY_WAIT_MS = 24 * 3_600_000;
export const OWNER_RECOVERY_WAIT_MS = 7 * 24 * 3_600_000;
/** How long a request waits for a trusted person's code. */
const ASKING_MS = 60 * 60_000;
/** How long a code works. */
export const CODE_MS = 10 * 60_000;
/** Wrong codes before the request ends (new codes don't reset it). */
export const MAX_ATTEMPTS = 5;
/** Recoveries under way for one account at once. */
const MAX_OPEN = 3;
/** After the wait, how long the new device has to finish. */
const FINISH_MS = 30 * 24 * 3_600_000;
const Uuid = z.uuid();

export const NO_TRUSTED = "This account has no trusted people yet, so it can't be recovered this way. If your passkey is backed up, choose “Continue with Face ID” on the sign-in page instead.";
const ENDED = "This recovery has ended. You can start again.";

const now = () => new Date().toISOString();
const bump = (userId: string) => adminClient().rpc("bump_device_requests", { p_user: userId });
const hashCode = (recoveryId: string, code: string) => createHash("sha256").update(`${recoveryId}:${code}`).digest("hex");
const when = (iso: string) => `${new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(new Date(iso))} UTC`;

type Person = { userId: string; agentId: string; name: string; handle: string };

/** People's own (personal) agents: their name and @address. */
async function peopleById(userIds: string[]): Promise<Map<string, Person>> {
  if (!userIds.length) return new Map();
  const { data } = await adminClient().from("agents").select("id, owner_id, display_name, handle").in("owner_id", [...new Set(userIds)]).eq("type", "personal");
  return new Map((data ?? []).map((a) => [a.owner_id, { userId: a.owner_id, agentId: a.id, name: a.display_name, handle: a.handle }]));
}
const nameOf = async (userId: string | null) => (userId ? (await peopleById([userId])).get(userId)?.name ?? null : null);

/** Your agent tells you in My Agent (never fails the step it's part of). */
async function note(userId: string, text: string) {
  const person = (await peopleById([userId])).get(userId);
  if (person) await tellOwner(userId, person.agentId, text).catch((e) => console.error("recovery note failed", e instanceof Error ? e.message : e));
}

async function acceptedHelpers(userId: string): Promise<string[]> {
  const { data } = await adminClient().from("trusted_people").select("helper_id").eq("user_id", userId).not("accepted_at", "is", null);
  return (data ?? []).map((r) => r.helper_id);
}
/** The person's devices and their trusted people's see the change (live where AGENTME is open). */
async function bumpAll(userId: string) {
  await Promise.all([userId, ...(await acceptedHelpers(userId))].map(bump));
}

// ---------------------------------------------------------------- Settings → Devices: your passkey, your trusted people

/** backed-up: a passkey is synced (Apple, Google, Microsoft, a password manager); this-device: none is; none: no passkey. */
export type BackupState = "backed-up" | "this-device" | "none";
export async function backupState(userId: string): Promise<BackupState> {
  const { data } = await adminClient().from("passkeys").select("backed_up").eq("user_id", userId);
  if (!data?.length) return "none";
  return data.some((p) => p.backed_up) ? "backed-up" : "this-device";
}

export type TrustedPerson = { id: string; name: string; handle: string; accepted: boolean };
export async function trustedPeopleOf(userId: string): Promise<TrustedPerson[]> {
  const { data } = await adminClient().from("trusted_people").select("id, helper_id, accepted_at").eq("user_id", userId).order("created_at");
  const people = await peopleById((data ?? []).map((r) => r.helper_id));
  return (data ?? []).flatMap((r) => {
    const p = people.get(r.helper_id);
    return p ? [{ id: r.id, name: p.name, handle: p.handle, accepted: Boolean(r.accepted_at) }] : [];
  });
}

/** Contacts who could be chosen: people (not businesses or guests), not chosen already. */
export async function possibleHelpers(userId: string): Promise<{ userId: string; name: string; handle: string }[]> {
  const db = adminClient();
  const own = (await peopleById([userId])).get(userId);
  if (!own) return [];
  const { data: links } = await db.from("contacts").select("requester_agent, addressee_agent").eq("status", "accepted").or(`requester_agent.eq.${own.agentId},addressee_agent.eq.${own.agentId}`).limit(500);
  const ids = (links ?? []).map((l) => (l.requester_agent === own.agentId ? l.addressee_agent : l.requester_agent));
  if (!ids.length) return [];
  const [{ data: agents }, { data: chosen }] = await Promise.all([
    db.from("agents").select("owner_id, display_name, handle").in("id", ids).eq("type", "personal").eq("guest", false),
    db.from("trusted_people").select("helper_id").eq("user_id", userId),
  ]);
  const taken = new Set((chosen ?? []).map((c) => c.helper_id));
  return (agents ?? [])
    .filter((a) => a.owner_id !== userId && !taken.has(a.owner_id))
    .map((a) => ({ userId: a.owner_id, name: a.display_name, handle: a.handle }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** You choose a contact; they're asked to accept (and only count once they have). */
export async function chooseTrustedPerson(userId: string, helperUserId: unknown): Promise<{ ok: true } | Err> {
  if (!Uuid.safeParse(helperUserId).success) return { error: "Choose one of your contacts." };
  const helper = String(helperUserId);
  const db = adminClient();
  const { count } = await db.from("trusted_people").select("id", { count: "exact", head: true }).eq("user_id", userId);
  if ((count ?? 0) >= MAX_TRUSTED) return { error: `You can choose up to ${MAX_TRUSTED} trusted people.` };
  if (!(await possibleHelpers(userId)).some((p) => p.userId === helper)) return { error: "Choose one of your contacts." };
  const { error } = await db.from("trusted_people").insert({ user_id: userId, helper_id: helper });
  if (error) return { error: error.code === "23505" ? "They're already one of your trusted people." : "Couldn't save that. Please try again." };
  const owner = (await peopleById([userId])).get(userId);
  if (owner) await note(helper, `🤝 ${owner.name} (@${owner.handle}) chose you as a trusted person. If they ever lose all their devices, you can help them get back into AGENTME by confirming it's really them. Accept or decline in Settings → Devices.`);
  await bump(helper);
  return { ok: true };
}

/** You no longer trust them: a recovery they vouched for (a code they gave) stops too. */
export async function removeTrustedPerson(userId: string, id: unknown): Promise<void> {
  if (!Uuid.safeParse(id).success) return;
  const db = adminClient();
  const { data } = await db.from("trusted_people").delete().eq("id", String(id)).eq("user_id", userId).select("helper_id").maybeSingle();
  if (!data) return;
  await db.from("account_recoveries").update({ status: "cancelled", ended_at: now(), ended_by: "owner", code_hash: null })
    .eq("user_id", userId).eq("helper_id", data.helper_id).in("status", ["asking", "waiting"]);
  await bump(data.helper_id);
  await bump(userId);
}

/** People who chose you: their requests to accept, and those you help. */
export type Helping = { id: string; name: string; handle: string; accepted: boolean };
export async function helpingFor(helperId: string): Promise<Helping[]> {
  const { data } = await adminClient().from("trusted_people").select("id, user_id, accepted_at").eq("helper_id", helperId).order("created_at");
  const people = await peopleById((data ?? []).map((r) => r.user_id));
  return (data ?? []).flatMap((r) => {
    const p = people.get(r.user_id);
    return p ? [{ id: r.id, name: p.name, handle: p.handle, accepted: Boolean(r.accepted_at) }] : [];
  });
}

/** Accept being someone's trusted person, or decline (or stop, later): they're told either way. */
export async function answerTrustedRequest(helperId: string, id: unknown, accept: boolean): Promise<{ ok: true } | Err> {
  if (!Uuid.safeParse(id).success) return { error: "That request isn't there any more." };
  const db = adminClient();
  const { data: row } = await db.from("trusted_people").select("id, user_id, accepted_at").eq("id", String(id)).eq("helper_id", helperId).maybeSingle();
  if (!row) return { error: "That request isn't there any more." };
  const name = (await nameOf(helperId)) ?? "Your contact";
  if (accept) {
    if (!row.accepted_at) {
      await db.from("trusted_people").update({ accepted_at: now() }).eq("id", row.id);
      await note(row.user_id, `🤝 ${name} accepted: they can help you get back into AGENTME if you ever lose all your devices.`);
    }
  } else {
    await db.from("trusted_people").delete().eq("id", row.id);
    // A code they gave and nobody has used yet stops working (a recovery already under way still alerts the person).
    await db.from("account_recoveries").update({ code_hash: null }).eq("user_id", row.user_id).eq("helper_id", helperId).eq("status", "asking");
    await note(row.user_id, row.accepted_at ? `${name} is no longer one of your trusted people.` : `${name} declined to be your trusted person.`);
  }
  await bump(row.user_id);
  return { ok: true };
}

/** Everything Settings → Devices shows about getting back in. */
export async function recoveryState(userId: string) {
  const [backup, trusted, candidates, helping] = await Promise.all([backupState(userId), trustedPeopleOf(userId), possibleHelpers(userId), helpingFor(userId)]);
  return { backup, trusted, candidates, helping };
}

// ---------------------------------------------------------------- on the new device

export async function recoveryChallenge() {
  const challenge = await newChallenge("recovery-request");
  return { challengeId: challenge.id, challenge: challenge.challenge };
}

/** "I've lost my devices": the new device asks, with its own (proven) key; your trusted people are asked to help. */
export async function startRecovery(input: { handle: unknown; challengeId: unknown; device: NewDevice }): Promise<{ recoveryId: string; claimNonce: string } | Err> {
  const open = await spendChallenge(input.challengeId, "recovery-request");
  if (!open) return { error: TOO_SLOW };
  const device = checkNewDevice(input.device, "recovery-request", open.challenge);
  if ("error" in device) return device;
  const userId = await accountOf(input.handle);
  if (!userId) return { error: "There's no AGENTME account with that @address." };
  const helpers = await acceptedHelpers(userId);
  if (!helpers.length) return { error: NO_TRUSTED };
  const db = adminClient();
  const { data: current } = await db.from("account_recoveries").select("status, expires_at").eq("user_id", userId).in("status", ["asking", "waiting"]);
  const underway = (current ?? []).filter((r) => r.status === "waiting" || Date.parse(r.expires_at) > Date.now()).length;
  if (underway >= MAX_OPEN) return { error: "Too many recoveries are under way for this account. Please try again later." };
  const claimNonce = randomBytes(32).toString("base64url");
  const { data, error } = await db.from("account_recoveries").insert({
    user_id: userId, public_key: device.jwk, label: device.label, claim_nonce: claimNonce, expires_at: new Date(Date.now() + ASKING_MS).toISOString(),
  }).select("id").single();
  if (error || !data) return { error: "Couldn't start. Please try again." };
  // Your trusted people see it when they open AGENTME (at once, if it's open).
  await Promise.all(helpers.map(bump));
  return { recoveryId: data.id, claimNonce };
}

export type RecoveryStatus = { status: "asking" | "waiting" | "ready" | "done" | "cancelled" | "expired"; readyAt?: string };

/** Where a recovery is (the id is unguessable; the answer says nothing else). */
export async function recoveryStatus(recoveryId: unknown): Promise<RecoveryStatus> {
  if (!Uuid.safeParse(recoveryId).success) return { status: "expired" };
  const { data } = await adminClient().from("account_recoveries").select("status, expires_at, ready_at").eq("id", String(recoveryId)).maybeSingle();
  if (!data) return { status: "expired" };
  if (data.status === "asking") return { status: Date.parse(data.expires_at) > Date.now() ? "asking" : "expired" };
  if (data.status === "waiting" && data.ready_at) {
    const ready = Date.parse(data.ready_at);
    if (ready > Date.now()) return { status: "waiting", readyAt: data.ready_at };
    return Date.now() - ready < FINISH_MS ? { status: "ready", readyAt: data.ready_at } : { status: "expired" };
  }
  return { status: data.status === "done" ? "done" : "cancelled" };
}

async function ownsBusiness(userId: string) {
  const { count } = await adminClient().from("business_managers").select("user_id", { count: "exact", head: true }).eq("user_id", userId).eq("role", "owner");
  return (count ?? 0) > 0;
}

/** The code your trusted person read you, entered on the new device (which signs with its key): the wait starts. */
export async function enterRecoveryCode(input: { recoveryId: unknown; code: unknown; signature: unknown }): Promise<{ readyAt: string } | Err> {
  if (!Uuid.safeParse(input.recoveryId).success) return { error: ENDED };
  const db = adminClient();
  const { data: r } = await db.from("account_recoveries").select("id, user_id, public_key, label, claim_nonce, status, expires_at, helper_id, code_hash, code_expires_at, attempts").eq("id", String(input.recoveryId)).maybeSingle();
  if (!r || r.status !== "asking" || Date.parse(r.expires_at) <= Date.now()) return { error: ENDED };
  const jwk = DeviceJwk.safeParse(r.public_key);
  if (!jwk.success || !verifyDeviceSignature(jwk.data, deviceMessage("recovery-code", relyingParty().origin, r.claim_nonce), String(input.signature ?? ""))) return { error: NOT_CHECKED };
  if (!r.code_hash || !r.code_expires_at || Date.parse(r.code_expires_at) <= Date.now()) return { error: "There's no code yet, or it has expired. Ask your trusted person for a new one." };
  const code = String(input.code ?? "").replace(/\D/g, "");
  const right = code.length === 6 && timingSafeEqual(Buffer.from(hashCode(r.id, code)), Buffer.from(r.code_hash));
  if (!right) {
    const attempts = r.attempts + 1;
    const stop = attempts >= MAX_ATTEMPTS;
    // Counted once per try (a concurrent try fails instead of going uncounted).
    const { data: counted } = await db.from("account_recoveries").update({ attempts, ...(stop ? { status: "cancelled", ended_at: now(), ended_by: "attempts", code_hash: null } : {}) })
      .eq("id", r.id).eq("status", "asking").eq("attempts", r.attempts).select("id").maybeSingle();
    if (!counted) return { error: TOO_SLOW };
    if (!stop) return { error: `That code isn't right. ${MAX_ATTEMPTS - attempts} ${MAX_ATTEMPTS - attempts === 1 ? "try" : "tries"} left.` };
    await note(r.user_id, `🛡️ Someone tried to get into your account on a new ${r.label} with wrong codes, so it was stopped. Nothing changed.`);
    await bumpAll(r.user_id);
    return { error: "That code wasn't right too many times, so this recovery was stopped. You can start again." };
  }
  const readyAt = new Date(Date.now() + ((await ownsBusiness(r.user_id)) ? OWNER_RECOVERY_WAIT_MS : RECOVERY_WAIT_MS)).toISOString();
  const { data: started } = await db.from("account_recoveries").update({ status: "waiting", verified_at: now(), ready_at: readyAt, code_hash: null })
    .eq("id", r.id).eq("status", "asking").eq("attempts", r.attempts).select("id").maybeSingle();
  if (!started) return { error: TOO_SLOW };
  // Your devices are told at once, everywhere they can be: in AGENTME (live), in My Agent, and by an alert.
  const helper = await nameOf(r.helper_id);
  await note(r.user_id, `⚠️ Someone is getting back into your account on a new ${r.label}${helper ? `, with ${helper}'s help` : ""}. They'll be in on ${when(readyAt)}. If it isn't you, open AGENTME and cancel it now.`);
  await sendPush([r.user_id], { title: "AGENTME", body: `Someone is getting into your account on a new ${r.label}. Not you? Cancel it.`, url: "/chats", tag: `recovery-${r.id}` }, { ttlSeconds: 24 * 3600 });
  await bumpAll(r.user_id);
  return { readyAt };
}

/** After the wait: the new device sets up Face ID (a passkey for this account). */
export async function beginFinishRecovery(recoveryId: unknown): Promise<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON } | Err> {
  const r = await readyRecovery(recoveryId);
  if (!r) return { error: ENDED };
  const person = (await peopleById([r.user_id])).get(r.user_id);
  const userName = person ? `@${person.handle}` : "AGENTME";
  const { rpID, rpName } = relyingParty();
  const options = await generateRegistrationOptions({
    rpName, rpID, userName, userDisplayName: person?.name ?? userName, userID: isoBase64URL.toBuffer(isoBase64URL.fromUTF8String(r.user_id)),
    attestationType: "none", authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  const challenge = await newChallenge("recovery-finish", { challenge: options.challenge, data: { recoveryId: r.id } });
  return { challengeId: challenge.id, options };
}

/** The device that asked (its key signs this challenge) and its new Face ID: the account is theirs again. */
export async function finishRecovery(input: { challengeId: unknown; registration: RegistrationResponseJSON; signature: unknown }): Promise<{ userId: string; keyId: string } | Err> {
  const open = await spendChallenge(input.challengeId, "recovery-finish");
  if (!open) return { error: TOO_SLOW };
  const r = await readyRecovery(open.data?.recoveryId);
  if (!r) return { error: ENDED };
  const jwk = DeviceJwk.safeParse(r.public_key);
  if (!jwk.success || !verifyDeviceSignature(jwk.data, deviceMessage("recovery-finish", relyingParty().origin, open.challenge), String(input.signature ?? ""))) return { error: NOT_CHECKED };
  const { rpID, origin } = relyingParty();
  let info;
  try {
    const verified = await verifyRegistrationResponse({ response: input.registration, expectedChallenge: open.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    info = verified.verified ? verified.registrationInfo : undefined;
  } catch { /* checked below */ }
  if (!info) return { error: NOT_CHECKED };
  const { credential } = info;
  return completeRecovery(r.id, {
    credential_id: credential.id, public_key: isoBase64URL.fromBuffer(credential.publicKey), counter: credential.counter,
    transports: credential.transports ?? [], device_type: info.credentialDeviceType, backed_up: info.credentialBackedUp,
  });
}

export type NewPasskey = { credential_id: string; public_key: string; counter: number; transports: string[]; device_type: string; backed_up: boolean };

/**
 * The checked device becomes the account's device: its passkey and key are kept, every other device key stops
 * working, and the other recoveries end. Once (a second finish finds it done). The signed-in step ends the
 * other sessions. Separate from the checks above so it's tested on its own.
 */
export async function completeRecovery(recoveryId: string, passkey: NewPasskey): Promise<{ userId: string; keyId: string } | Err> {
  const db = adminClient();
  const { data: r } = await db.from("account_recoveries").select("id, user_id, public_key, label, helper_id, status, ready_at").eq("id", recoveryId).maybeSingle();
  const jwk = DeviceJwk.safeParse(r?.public_key);
  if (!r || !jwk.success || r.status !== "waiting" || !r.ready_at || Date.parse(r.ready_at) > Date.now()) return { error: ENDED };
  const { data: added, error } = await db.from("passkeys").insert({ user_id: r.user_id, ...passkey, name: `Sign-in · ${r.label}`.slice(0, 60) }).select("id").single();
  if (error || !added) return { error: error?.code === "23505" ? "That passkey is already set up." : "Couldn't save your passkey. Please try again." };
  const { data: done } = await db.from("account_recoveries").update({ status: "done", ended_at: now(), ended_by: "recovered" }).eq("id", r.id).eq("status", "waiting").select("id").maybeSingle();
  if (!done) {
    await db.from("passkeys").delete().eq("id", added.id);
    return { error: ENDED };
  }
  // The lost devices (and whoever has them) can't sign in with their keys any more.
  await db.from("device_keys").update({ revoked_at: now() }).eq("user_id", r.user_id).is("revoked_at", null);
  await db.from("account_recoveries").update({ status: "cancelled", ended_at: now(), ended_by: "recovered" }).eq("user_id", r.user_id).in("status", ["asking", "waiting"]);
  const saved = await saveDeviceKey(r.user_id, { jwk: jwk.data, label: r.label });
  if ("error" in saved) return saved;
  const helper = await nameOf(r.helper_id);
  await note(r.user_id, `🔑 You're back in on your new ${r.label}${helper ? `, with ${helper}'s help` : ""}. Your other devices were signed out. If someone could still unlock a lost one, remove its passkey in Settings → Passkeys.`);
  await bumpAll(r.user_id);
  return { userId: r.user_id, keyId: saved.keyId };
}

async function readyRecovery(recoveryId: unknown) {
  if (!Uuid.safeParse(recoveryId).success) return null;
  const { data: r } = await adminClient().from("account_recoveries").select("id, user_id, public_key, status, ready_at").eq("id", String(recoveryId)).maybeSingle();
  if (!r || r.status !== "waiting" || !r.ready_at) return null;
  const ready = Date.parse(r.ready_at);
  return ready <= Date.now() && Date.now() - ready < FINISH_MS ? r : null;
}

// ---------------------------------------------------------------- on a trusted person's phone

export type HelpRequest = { id: string; name: string; handle: string; label: string; createdAt: string };

/** Recoveries waiting for your help (people who chose you, and you accepted). */
export async function recoveriesToHelp(helperId: string): Promise<HelpRequest[]> {
  const db = adminClient();
  const { data: rows } = await db.from("trusted_people").select("user_id").eq("helper_id", helperId).not("accepted_at", "is", null);
  const owners = (rows ?? []).map((r) => r.user_id);
  if (!owners.length) return [];
  const { data } = await db.from("account_recoveries").select("id, user_id, label, created_at").in("user_id", owners).eq("status", "asking").gt("expires_at", now()).order("created_at", { ascending: false }).limit(5);
  const people = await peopleById(owners);
  return (data ?? []).flatMap((r) => {
    const p = people.get(r.user_id);
    return p ? [{ id: r.id, name: p.name, handle: p.handle, label: r.label, createdAt: r.created_at }] : [];
  });
}

async function helpable(helperId: string, recoveryId: unknown) {
  if (!Uuid.safeParse(recoveryId).success) return null;
  const db = adminClient();
  const { data: r } = await db.from("account_recoveries").select("id, user_id, label, status, expires_at").eq("id", String(recoveryId)).maybeSingle();
  if (!r || r.status !== "asking" || Date.parse(r.expires_at) <= Date.now()) return null;
  const { data: trusted } = await db.from("trusted_people").select("id").eq("user_id", r.user_id).eq("helper_id", helperId).not("accepted_at", "is", null).maybeSingle();
  return trusted ? r : null;
}

/** "Yes, it's them" (the action has checked the helper's Face ID): a code for the new device. A new one replaces the last. */
export async function giveRecoveryCode(helperId: string, recoveryId: unknown): Promise<{ code: string } | Err> {
  const r = await helpable(helperId, recoveryId);
  if (!r) return { error: "That request has ended." };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { data } = await adminClient().from("account_recoveries").update({ helper_id: helperId, code_hash: hashCode(r.id, code), code_expires_at: new Date(Date.now() + CODE_MS).toISOString() })
    .eq("id", r.id).eq("status", "asking").select("id").maybeSingle();
  return data ? { code } : { error: "That request has ended." };
}

/** "No, it's not them": the request ends, and the person is told. */
export async function refuseRecovery(helperId: string, recoveryId: unknown): Promise<void> {
  const r = await helpable(helperId, recoveryId);
  if (!r) return;
  const { data } = await adminClient().from("account_recoveries").update({ status: "cancelled", ended_at: now(), ended_by: "helper", helper_id: helperId, code_hash: null })
    .eq("id", r.id).eq("status", "asking").select("id").maybeSingle();
  if (!data) return;
  await note(r.user_id, `🛡️ Someone asked to get into your account on a new ${r.label}, and ${(await nameOf(helperId)) ?? "your trusted person"} said it wasn't you, so it was stopped. Nothing changed.`);
  await bumpAll(r.user_id);
}

// ---------------------------------------------------------------- on your devices, during the wait

export type OngoingRecovery = { id: string; label: string; helper: string | null; readyAt: string };

/** Recoveries of your account under way (a trusted person's code was entered): "Not you? Cancel it." */
export async function recoveriesOf(userId: string): Promise<OngoingRecovery[]> {
  const { data } = await adminClient().from("account_recoveries").select("id, label, helper_id, ready_at").eq("user_id", userId).eq("status", "waiting").order("created_at", { ascending: false }).limit(MAX_OPEN);
  const people = await peopleById((data ?? []).flatMap((r) => (r.helper_id ? [r.helper_id] : [])));
  return (data ?? []).map((r) => ({ id: r.id, label: r.label, helper: r.helper_id ? people.get(r.helper_id)?.name ?? null : null, readyAt: r.ready_at! }));
}

/** It isn't you: the recovery stops (no Face ID needed to stop someone). */
export async function cancelRecovery(userId: string, recoveryId: unknown): Promise<boolean> {
  if (!Uuid.safeParse(recoveryId).success) return false;
  const { data } = await adminClient().from("account_recoveries").update({ status: "cancelled", ended_at: now(), ended_by: "owner", code_hash: null })
    .eq("id", String(recoveryId)).eq("user_id", userId).in("status", ["asking", "waiting"]).select("id").maybeSingle();
  if (data) await bumpAll(userId);
  return Boolean(data);
}
