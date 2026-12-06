/**
 * Signing in on a new device approved from one you already use, against the local database: the new
 * device proves its key and gets a number; a wrong number blocks the request; only that device (its key)
 * collects the approval, once; others can't touch your requests. The Face ID step is @simplewebauthn's
 * (tested there, and in the browser check). Isolated users, deleted afterwards.
 */
import { afterAll, describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as signWith } from "node:crypto";
import { admin, dbUp } from "./env";
import { DeviceJwk, deviceMessage } from "@/lib/signin/device-crypto";
import { DEVICE_LOGIN_DOMAIN } from "@/lib/signin/emails";
import { relyingParty } from "@/lib/passkeys/webauthn";
import { beginApprove, claimDeviceRequest, createDeviceRequest, denyRequest, devicesOf, finishApprove, pendingRequests, requestChallenge, requestStatus } from "@/lib/signin/device-requests";

const made: string[] = [];
const tag = crypto.randomUUID().slice(0, 6);
let n = 0;
/** A person with a personal agent (and a passkey, unless `passkey: false`). */
const person = async (opts: { passkey?: boolean } = {}) => {
  const id = crypto.randomUUID();
  const { error } = await admin().auth.admin.createUser({ id, email: `${id}@${DEVICE_LOGIN_DOMAIN}`, email_confirm: true });
  if (error) throw error;
  made.push(id);
  const handle = `dr${tag}${++n}`;
  await admin().from("agents").insert({ owner_id: id, handle, display_name: `Person ${n}`, type: "personal", contact_policy: "anyone" });
  if (opts.passkey !== false) await admin().from("passkeys").insert({ user_id: id, credential_id: `cred-${crypto.randomUUID()}`, public_key: "A".repeat(40), name: "Test passkey" });
  return { id, handle };
};
const deviceKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { kty, crv, x, y } = publicKey.export({ format: "jwk" }) as Record<string, string>;
  return { jwk: DeviceJwk.parse({ kty, crv, x, y }), signs: (message: string) => signWith("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url") };
};
const ask = async (handle: string, key = deviceKey()) => {
  const { challengeId, challenge } = await requestChallenge();
  const result = await createDeviceRequest({ handle, challengeId, device: { jwk: key.jwk, signature: key.signs(deviceMessage("device-request", relyingParty().origin, challenge)), label: "Windows computer" } });
  return { result, key };
};
const approveInDb = (requestId: string) => admin().from("device_requests").update({ status: "approved", approved_at: new Date().toISOString() }).eq("id", requestId);
const claimNonce = async (requestId: string) => (await admin().from("device_requests").select("claim_nonce").eq("id", requestId).single()).data!.claim_nonce as string;

afterAll(async () => {
  for (const id of made) { await admin().from("agents").delete().eq("owner_id", id); await admin().auth.admin.deleteUser(id); }
});

describe.skipIf(!dbUp)("a new device asking to sign in", () => {
  it("gets a 2-digit number; the person's devices see the request (and are told something changed)", async () => {
    const p = await person();
    const { result } = await ask(`@${p.handle}`);
    if ("error" in result) throw new Error(result.error);
    expect(result.number).toMatch(/^[1-9][0-9]$/);
    expect(await requestStatus(result.requestId)).toBe("pending");
    expect((await pendingRequests(p.id)).map((r) => r.id)).toEqual([result.requestId]);
    expect((await admin().from("device_request_versions").select("revision").eq("user_id", p.id).single()).data?.revision).toBeGreaterThanOrEqual(1);
  });

  it("refused: an unknown @address, an account without Face ID yet, or a key signed by another key", async () => {
    expect((await ask(`nobody${tag}`)).result).toMatchObject({ error: expect.stringMatching(/no AGENTME account/) });
    const noPasskey = await person({ passkey: false });
    expect((await ask(noPasskey.handle)).result).toMatchObject({ error: expect.stringMatching(/can't approve new devices/) });
    const p = await person();
    const { challengeId, challenge } = await requestChallenge();
    const key = deviceKey(), other = deviceKey();
    expect(await createDeviceRequest({ handle: p.handle, challengeId, device: { jwk: key.jwk, signature: other.signs(deviceMessage("device-request", relyingParty().origin, challenge)), label: "X" } })).toMatchObject({ error: expect.any(String) });
  });

  it("at most 3 waiting for one account", async () => {
    const p = await person();
    for (let i = 0; i < 3; i++) expect((await ask(p.handle)).result).toHaveProperty("requestId");
    expect((await ask(p.handle)).result).toMatchObject({ error: expect.stringMatching(/Too many sign-in requests/) });
  });
});

describe.skipIf(!dbUp)("approving and collecting", () => {
  it("nothing to collect before approval; a wrong number blocks the request (no second try)", async () => {
    const p = await person();
    const { result, key } = await ask(p.handle);
    if ("error" in result) throw new Error(result.error);
    expect(await claimDeviceRequest({ requestId: result.requestId, signature: key.signs(deviceMessage("device-claim", relyingParty().origin, result.claimNonce)) })).toMatchObject({ error: expect.any(String) });
    const begun = await beginApprove(p.id, `@${p.handle}`, result.requestId);
    if ("error" in begun) throw new Error(begun.error);
    expect(begun.kind).toBe("authenticate");
    const wrong = String(((Number(result.number) - 9) % 90) + 10);
    expect(await finishApprove(p.id, { challengeId: begun.challengeId, response: {} as never, number: wrong })).toMatchObject({ error: expect.stringMatching(/doesn't match/) });
    expect(await requestStatus(result.requestId)).toBe("denied");
    expect(await beginApprove(p.id, `@${p.handle}`, result.requestId)).toMatchObject({ error: expect.stringMatching(/expired/) });
  });

  it("someone else can't approve or block your request", async () => {
    const p = await person(), other = await person();
    const { result } = await ask(p.handle);
    if ("error" in result) throw new Error(result.error);
    expect(await beginApprove(other.id, `@${other.handle}`, result.requestId)).toMatchObject({ error: expect.stringMatching(/expired/) });
    await denyRequest(other.id, result.requestId);
    expect(await requestStatus(result.requestId)).toBe("pending");
  });

  it("once approved, only the device that asked (its key) collects it, once; it then appears in Devices", async () => {
    const p = await person();
    const { result, key } = await ask(p.handle);
    if ("error" in result) throw new Error(result.error);
    await approveInDb(result.requestId);
    const nonce = await claimNonce(result.requestId);
    expect(nonce).toBe(result.claimNonce);
    expect(await claimDeviceRequest({ requestId: result.requestId, signature: deviceKey().signs(deviceMessage("device-claim", relyingParty().origin, nonce)) })).toMatchObject({ error: expect.any(String) });
    const claimed = await claimDeviceRequest({ requestId: result.requestId, signature: key.signs(deviceMessage("device-claim", relyingParty().origin, nonce)) });
    expect(claimed).toMatchObject({ userId: p.id, keyId: expect.any(String) });
    expect(await claimDeviceRequest({ requestId: result.requestId, signature: key.signs(deviceMessage("device-claim", relyingParty().origin, nonce)) })).toMatchObject({ error: expect.any(String) });
    expect((await devicesOf(p.id)).map((d) => d.label)).toEqual(["Windows computer"]);
  });

  it("an approval not collected in time expires; an unanswered request too", async () => {
    const p = await person();
    const { result, key } = await ask(p.handle);
    if ("error" in result) throw new Error(result.error);
    await admin().from("device_requests").update({ status: "approved", approved_at: new Date(Date.now() - 10 * 60_000).toISOString() }).eq("id", result.requestId);
    expect(await claimDeviceRequest({ requestId: result.requestId, signature: key.signs(deviceMessage("device-claim", relyingParty().origin, result.claimNonce)) })).toMatchObject({ error: expect.any(String) });
    const second = (await ask(p.handle)).result;
    if ("error" in second) throw new Error(second.error);
    await admin().from("device_requests").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", second.requestId);
    expect(await requestStatus(second.requestId)).toBe("expired");
    expect(await pendingRequests(p.id)).toEqual([]);
  });
});
