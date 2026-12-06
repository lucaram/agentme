/**
 * Getting back in with a trusted person, against the local database: choosing them (contacts who accept),
 * the new device's request, the trusted person's code (only on the device that asked, five tries), the wait
 * (24 hours; 7 days for business owners), stopping it (you, or your trusted person), and finishing: the new
 * device becomes the account's device and the others stop working. The Face ID steps are @simplewebauthn's
 * (and the browser check's). Isolated users, deleted afterwards.
 */
import { afterAll, describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as signWith } from "node:crypto";
import { admin, dbUp } from "./env";
import { DeviceJwk, deviceMessage } from "@/lib/signin/device-crypto";
import { DEVICE_LOGIN_DOMAIN } from "@/lib/signin/emails";
import { relyingParty } from "@/lib/passkeys/webauthn";
import {
  MAX_ATTEMPTS, NO_TRUSTED, OWNER_RECOVERY_WAIT_MS, RECOVERY_WAIT_MS, answerTrustedRequest, beginFinishRecovery, cancelRecovery, chooseTrustedPerson, completeRecovery,
  enterRecoveryCode, finishRecovery, giveRecoveryCode, helpingFor, possibleHelpers, recoveriesOf, recoveriesToHelp, recoveryChallenge, recoveryStatus, refuseRecovery,
  removeTrustedPerson, startRecovery, trustedPeopleOf,
} from "@/lib/signin/recovery";

const made: string[] = [];
const tag = crypto.randomUUID().slice(0, 6);
let n = 0;
const db = () => admin();
const person = async (type: "personal" | "business" = "personal") => {
  const id = crypto.randomUUID();
  const { error } = await db().auth.admin.createUser({ id, email: `${id}@${DEVICE_LOGIN_DOMAIN}`, email_confirm: true });
  if (error) throw error;
  made.push(id);
  const handle = `rc${tag}${++n}`;
  const { data: agent } = await db().from("agents").insert({ owner_id: id, handle, display_name: `Person ${n}`, type, contact_policy: "anyone" }).select("id").single();
  return { id, handle, agentId: agent!.id, name: `Person ${n}` };
};
type P = Awaited<ReturnType<typeof person>>;
const befriend = (a: P, b: P) => db().from("contacts").insert({ requester_agent: a.agentId, addressee_agent: b.agentId, status: "accepted" });
const trust = (owner: P, helper: P) => db().from("trusted_people").insert({ user_id: owner.id, helper_id: helper.id, accepted_at: new Date().toISOString() });
const deviceKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { kty, crv, x, y } = publicKey.export({ format: "jwk" }) as Record<string, string>;
  return { jwk: DeviceJwk.parse({ kty, crv, x, y }), signs: (message: string) => signWith("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url") };
};
type Key = ReturnType<typeof deviceKey>;
const origin = () => relyingParty().origin;
const ask = async (handle: string, key: Key = deviceKey()) => {
  const { challengeId, challenge } = await recoveryChallenge();
  const result = await startRecovery({ handle, challengeId, device: { jwk: key.jwk, signature: key.signs(deviceMessage("recovery-request", origin(), challenge)), label: "iPhone" } });
  if ("error" in result) throw new Error(result.error);
  return { ...result, key };
};
const enter = (recovery: { recoveryId: string; claimNonce: string; key: Key }, code: string, key = recovery.key) =>
  enterRecoveryCode({ recoveryId: recovery.recoveryId, code, signature: key.signs(deviceMessage("recovery-code", origin(), recovery.claimNonce)) });
const codeFor = async (helper: P, recoveryId: string) => {
  const given = await giveRecoveryCode(helper.id, recoveryId);
  if ("error" in given) throw new Error(given.error);
  return given.code;
};
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");
const row = async (id: string) => (await db().from("account_recoveries").select("*").eq("id", id).single()).data!;
const newPasskey = () => ({ credential_id: `cred-${crypto.randomUUID()}`, public_key: "A".repeat(40), counter: 0, transports: ["internal"], device_type: "multiDevice", backed_up: true });

afterAll(async () => {
  for (const id of made) { await db().from("agents").delete().eq("owner_id", id); await db().auth.admin.deleteUser(id); }
});

describe.skipIf(!dbUp)("choosing trusted people", () => {
  it("only your contacts (people), up to two; they count once they accept, and either side can end it", async () => {
    const [owner, a, b, c, stranger] = [await person(), await person(), await person(), await person(), await person()];
    for (const p of [a, b, c]) await befriend(owner, p);
    expect((await possibleHelpers(owner.id)).map((p) => p.userId).sort()).toEqual([a.id, b.id, c.id].sort());
    expect(await chooseTrustedPerson(owner.id, stranger.id)).toMatchObject({ error: expect.stringMatching(/contacts/) });
    expect(await chooseTrustedPerson(owner.id, a.id)).toEqual({ ok: true });
    expect(await chooseTrustedPerson(owner.id, b.id)).toEqual({ ok: true });
    expect(await chooseTrustedPerson(owner.id, c.id)).toMatchObject({ error: expect.stringMatching(/up to 2/) });
    expect(await trustedPeopleOf(owner.id)).toMatchObject([{ name: a.name, accepted: false }, { name: b.name, accepted: false }]);
    // Asked, not yet accepted: nobody can help yet.
    const { challengeId, challenge } = await recoveryChallenge();
    const key = deviceKey();
    expect(await startRecovery({ handle: owner.handle, challengeId, device: { jwk: key.jwk, signature: key.signs(deviceMessage("recovery-request", origin(), challenge)), label: "iPhone" } })).toEqual({ error: NO_TRUSTED });
    const [asked] = await helpingFor(a.id);
    expect(asked).toMatchObject({ name: owner.name, accepted: false });
    expect(await answerTrustedRequest(c.id, asked.id, true)).toMatchObject({ error: expect.any(String) }); // not theirs
    expect(await answerTrustedRequest(a.id, asked.id, true)).toEqual({ ok: true });
    expect((await trustedPeopleOf(owner.id))[0]).toMatchObject({ name: a.name, accepted: true });
    const [askedB] = await helpingFor(b.id);
    await answerTrustedRequest(b.id, askedB.id, false); // declined: gone
    expect(await trustedPeopleOf(owner.id)).toHaveLength(1);
  });
});

describe.skipIf(!dbUp)("getting back in with a trusted person", () => {
  it("their code works only on the device that asked; then the wait starts and your devices are told", async () => {
    const [owner, helper, stranger] = [await person(), await person(), await person()];
    await trust(owner, helper);
    const recovery = await ask(`@${owner.handle}`);
    expect(await recoveryStatus(recovery.recoveryId)).toEqual({ status: "asking" });
    expect((await recoveriesToHelp(helper.id)).map((r) => r.id)).toEqual([recovery.recoveryId]);
    expect(await recoveriesToHelp(stranger.id)).toEqual([]);
    expect(await giveRecoveryCode(stranger.id, recovery.recoveryId)).toMatchObject({ error: expect.stringMatching(/ended/) });
    expect(await enter(recovery, "123456")).toMatchObject({ error: expect.stringMatching(/no code yet/) });
    const code = await codeFor(helper, recovery.recoveryId);
    expect(code).toMatch(/^[0-9]{6}$/);
    expect(await enter(recovery, code, deviceKey())).toMatchObject({ error: expect.stringMatching(/couldn't be checked/) }); // another device
    expect(await enter(recovery, wrong(code))).toMatchObject({ error: expect.stringMatching(new RegExp(`${MAX_ATTEMPTS - 1} tries left`)) });
    const entered = await enter(recovery, code);
    if ("error" in entered) throw new Error(entered.error);
    expect(Math.abs(Date.parse(entered.readyAt) - Date.now() - RECOVERY_WAIT_MS)).toBeLessThan(60_000);
    expect(await recoveryStatus(recovery.recoveryId)).toEqual({ status: "waiting", readyAt: expect.any(String) });
    expect(await recoveriesOf(owner.id)).toMatchObject([{ id: recovery.recoveryId, label: "iPhone", helper: helper.name }]);
    expect(await recoveriesToHelp(helper.id)).toEqual([]);
    // Not before the wait is over.
    expect(await beginFinishRecovery(recovery.recoveryId)).toMatchObject({ error: expect.any(String) });
    expect(await completeRecovery(recovery.recoveryId, newPasskey())).toMatchObject({ error: expect.any(String) });
    const { data: note } = await db().from("messages").select("content").eq("sender_agent_id", owner.agentId).ilike("content", "%getting back into your account%");
    expect(note?.length).toBe(1);
  });

  it("someone who owns a business waits 7 days", async () => {
    const [owner, helper, business] = [await person(), await person(), await person("business")];
    await trust(owner, helper);
    const { error } = await db().from("business_managers").insert({ business_agent_id: business.agentId, user_id: owner.id, role: "owner" });
    expect(error).toBeNull();
    const recovery = await ask(owner.handle);
    const entered = await enter(recovery, await codeFor(helper, recovery.recoveryId));
    if ("error" in entered) throw new Error(entered.error);
    expect(Math.abs(Date.parse(entered.readyAt) - Date.now() - OWNER_RECOVERY_WAIT_MS)).toBeLessThan(60_000);
  });

  it("stopped: by wrong codes, by the trusted person (\"it isn't them\"), or by you", async () => {
    const [owner, helper, stranger] = [await person(), await person(), await person()];
    await trust(owner, helper);
    const guessed = await ask(owner.handle);
    const code = await codeFor(helper, guessed.recoveryId);
    for (let i = 1; i < MAX_ATTEMPTS; i++) await enter(guessed, wrong(code));
    expect(await enter(guessed, wrong(code))).toMatchObject({ error: expect.stringMatching(/too many times/) });
    expect(await enter(guessed, code)).toMatchObject({ error: expect.stringMatching(/ended/) }); // the right one, too late
    expect(await recoveryStatus(guessed.recoveryId)).toEqual({ status: "cancelled" });

    const refused = await ask(owner.handle);
    await refuseRecovery(helper.id, refused.recoveryId);
    expect((await row(refused.recoveryId))).toMatchObject({ status: "cancelled", ended_by: "helper" });

    const cancelled = await ask(owner.handle);
    await enter(cancelled, await codeFor(helper, cancelled.recoveryId));
    expect(await cancelRecovery(stranger.id, cancelled.recoveryId)).toBe(false);
    expect(await cancelRecovery(owner.id, cancelled.recoveryId)).toBe(true);
    expect(await recoveryStatus(cancelled.recoveryId)).toEqual({ status: "cancelled" });
    expect(await recoveriesOf(owner.id)).toEqual([]);
  });

  it("after the wait: the device that asked becomes the account's device, once; the lost ones stop working", async () => {
    const [owner, helper] = [await person(), await person()];
    await trust(owner, helper);
    const lost = await db().from("device_keys").insert({ user_id: owner.id, public_key: deviceKey().jwk, label: "Old phone" }).select("id").single();
    const recovery = await ask(owner.handle);
    await enter(recovery, await codeFor(helper, recovery.recoveryId));
    await db().from("account_recoveries").update({ ready_at: new Date(Date.now() - 1000).toISOString() }).eq("id", recovery.recoveryId);
    expect(await recoveryStatus(recovery.recoveryId)).toMatchObject({ status: "ready" });

    // Finishing needs this device's own key, and a real Face ID (nothing is used up when it fails).
    const begun = await beginFinishRecovery(recovery.recoveryId);
    if ("error" in begun) throw new Error(begun.error);
    expect(await finishRecovery({ challengeId: begun.challengeId, registration: {} as never, signature: deviceKey().signs(deviceMessage("recovery-finish", origin(), begun.options.challenge)) })).toMatchObject({ error: expect.stringMatching(/couldn't be checked/) });
    const again = await beginFinishRecovery(recovery.recoveryId);
    if ("error" in again) throw new Error(again.error);
    expect(await finishRecovery({ challengeId: again.challengeId, registration: {} as never, signature: recovery.key.signs(deviceMessage("recovery-finish", origin(), again.options.challenge)) })).toMatchObject({ error: expect.stringMatching(/couldn't be checked/) });
    expect((await row(recovery.recoveryId)).status).toBe("waiting");

    const passkey = newPasskey();
    const done = await completeRecovery(recovery.recoveryId, passkey);
    if ("error" in done) throw new Error(done.error);
    expect(done.userId).toBe(owner.id);
    const { data: keys } = await db().from("device_keys").select("id, label, revoked_at").eq("user_id", owner.id);
    expect(keys?.find((k) => k.id === lost.data!.id)?.revoked_at).not.toBeNull();
    expect(keys?.filter((k) => !k.revoked_at).map((k) => k.id)).toEqual([done.keyId]);
    expect((await db().from("passkeys").select("credential_id, backed_up").eq("user_id", owner.id)).data).toEqual([{ credential_id: passkey.credential_id, backed_up: true }]);
    expect(await recoveryStatus(recovery.recoveryId)).toEqual({ status: "done" });
    expect(await completeRecovery(recovery.recoveryId, newPasskey())).toMatchObject({ error: expect.any(String) });
  });

  it("someone you no longer trust: what they vouched for stops; a code they gave stops working", async () => {
    const [owner, helper, other] = [await person(), await person(), await person()];
    await trust(owner, helper); await trust(owner, other);
    const vouched = await ask(owner.handle);
    await enter(vouched, await codeFor(helper, vouched.recoveryId));
    const pending = await ask(owner.handle);
    const unused = await codeFor(other, pending.recoveryId);
    const [helperRow, otherRow] = await trustedPeopleOf(owner.id);
    await removeTrustedPerson(owner.id, helperRow.id);
    expect(await recoveryStatus(vouched.recoveryId)).toEqual({ status: "cancelled" });
    expect(await answerTrustedRequest(other.id, otherRow.id, false)).toEqual({ ok: true }); // they stop helping
    expect(await enter(pending, unused)).toMatchObject({ error: expect.stringMatching(/no code yet/) });
  });

  it("refused: an unknown @address, an account without trusted people, a key signed by another key", async () => {
    const lonely = await person();
    const key = deviceKey();
    const start = async (handle: string, signer: Key) => {
      const { challengeId, challenge } = await recoveryChallenge();
      return startRecovery({ handle, challengeId, device: { jwk: key.jwk, signature: signer.signs(deviceMessage("recovery-request", origin(), challenge)), label: "iPhone" } });
    };
    expect(await start(`nobody${tag}`, key)).toMatchObject({ error: expect.stringMatching(/no AGENTME account/) });
    expect(await start(lonely.handle, key)).toEqual({ error: NO_TRUSTED });
    expect(await start(lonely.handle, deviceKey())).toMatchObject({ error: expect.stringMatching(/couldn't be checked/) });
  });
});
