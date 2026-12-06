/**
 * Signing in without a password, against the local database: a device key signs a one-time challenge
 * (once, for one purpose, before it expires, only while the key is linked), and the session starts only
 * for confirmed accounts. Passkey checks are @simplewebauthn's (tested there); here, that a bad one makes
 * no account. Isolated users, deleted afterwards.
 */
import { afterAll, describe, expect, it } from "vitest";
import { generateKeyPairSync, sign as signWith } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { ANON_KEY, SUPABASE_URL, admin, dbUp } from "./env";
import { DeviceJwk, deviceMessage } from "@/lib/signin/device-crypto";
import { DEVICE_LOGIN_DOMAIN } from "@/lib/signin/emails";
import { relyingParty } from "@/lib/passkeys/webauthn";
import { beginLink, beginPasskeyLogin, deviceChallenge, deviceLogin, finishLink, finishSignup, beginSignup, revokeDeviceKey, startSession } from "@/lib/signin/device-login";

const made: string[] = [];
const newUser = async (opts: { email?: string; confirmed?: boolean } = {}) => {
  const id = crypto.randomUUID();
  const { data, error } = await admin().auth.admin.createUser({ id, email: opts.email ?? `${id}@${DEVICE_LOGIN_DOMAIN}`, email_confirm: opts.confirmed ?? true, ...(opts.email ? { password: `pw-${id}` } : {}) });
  if (error) throw error;
  made.push(data.user.id);
  return data.user.id;
};
const deviceKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { kty, crv, x, y } = publicKey.export({ format: "jwk" }) as Record<string, string>;
  return { jwk: DeviceJwk.parse({ kty, crv, x, y }), signs: (message: string) => signWith("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url") };
};
const linkKey = async (userId: string, key = deviceKey()) => {
  const { data, error } = await admin().from("device_keys").insert({ user_id: userId, public_key: key.jwk, label: "Test device" }).select("id").single();
  if (error) throw error;
  return { ...key, keyId: data.id as string };
};
const signIn = async (key: { keyId: string; signs: (m: string) => string }) => {
  const { challengeId, challenge } = await deviceChallenge();
  return { challengeId, challenge, result: await deviceLogin({ keyId: key.keyId, challengeId, signature: key.signs(deviceMessage("device-login", relyingParty().origin, challenge)) }) };
};

afterAll(async () => { for (const id of made) await admin().auth.admin.deleteUser(id); });

describe.skipIf(!dbUp)("signing in with a device key", () => {
  it("the device's signature over a fresh challenge signs in its account, once", async () => {
    const userId = await newUser();
    const key = await linkKey(userId);
    const first = await signIn(key);
    expect(first.result).toEqual({ userId });
    // The same challenge and signature again: refused (each challenge works once).
    const replay = await deviceLogin({ keyId: key.keyId, challengeId: first.challengeId, signature: key.signs(deviceMessage("device-login", relyingParty().origin, first.challenge)) });
    expect(replay).toMatchObject({ error: expect.stringMatching(/too long/) });
    expect((await admin().from("device_keys").select("last_used_at").eq("id", key.keyId).single()).data?.last_used_at).toBeTruthy();
  });

  it("another key's signature, another purpose's challenge, or an expired one: refused", async () => {
    const userId = await newUser();
    const key = await linkKey(userId);
    const other = deviceKey();
    const { challengeId, challenge } = await deviceChallenge();
    expect(await deviceLogin({ keyId: key.keyId, challengeId, signature: other.signs(deviceMessage("device-login", relyingParty().origin, challenge)) })).toMatchObject({ error: expect.any(String) });
    // A passkey-login challenge can't sign in a device key.
    const passkey = await beginPasskeyLogin();
    expect(await deviceLogin({ keyId: key.keyId, challengeId: passkey.challengeId, signature: key.signs(deviceMessage("device-login", relyingParty().origin, passkey.options.challenge)) })).toMatchObject({ error: expect.stringMatching(/too long/) });
    // Expired.
    const late = await deviceChallenge();
    await admin().from("auth_challenges").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", late.challengeId);
    expect(await deviceLogin({ keyId: key.keyId, challengeId: late.challengeId, signature: key.signs(deviceMessage("device-login", relyingParty().origin, late.challenge)) })).toMatchObject({ error: expect.stringMatching(/too long/) });
  });

  it("logging out forgets the device: its key stops working; nobody can revoke someone else's key", async () => {
    const userId = await newUser(), someoneElse = await newUser();
    const key = await linkKey(userId);
    expect(await revokeDeviceKey(someoneElse, key.keyId)).toBe(false);
    expect((await signIn(key)).result).toEqual({ userId });
    expect(await revokeDeviceKey(userId, key.keyId)).toBe(true);
    expect((await signIn(key)).result).toMatchObject({ forget: true });
    expect(await revokeDeviceKey(userId, "not-a-uuid")).toBe(false);
  });

  it("a removed (or unknown) key no longer signs in, and the device is told to forget it", async () => {
    const userId = await newUser();
    const key = await linkKey(userId);
    await admin().from("device_keys").update({ revoked_at: new Date().toISOString() }).eq("id", key.keyId);
    expect((await signIn(key)).result).toMatchObject({ forget: true });
    expect((await signIn({ ...key, keyId: crypto.randomUUID() })).result).toMatchObject({ forget: true });
  });
});

describe.skipIf(!dbUp)("starting the session", () => {
  const client = () => createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });

  it("a device-key account gets a session for itself (nothing is emailed)", async () => {
    const userId = await newUser();
    const supabase = client();
    expect(await startSession(userId, supabase)).toEqual({ ok: true, sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/), accessToken: expect.any(String) });
    expect((await supabase.auth.getUser()).data.user?.id).toBe(userId);
  });

  it("an unconfirmed email is refused (signing in this way would confirm it), and stays unconfirmed", async () => {
    const userId = await newUser({ email: `unconfirmed-${crypto.randomUUID()}@example.com`, confirmed: false });
    expect(await startSession(userId, client())).toMatchObject({ error: expect.stringMatching(/Confirm your email/) });
    expect((await admin().auth.admin.getUserById(userId)).data.user?.email_confirmed_at).toBeFalsy();
  });
});

describe.skipIf(!dbUp)("signing up and linking", () => {
  it("a passkey that can't be checked makes no account, and its challenge is spent", async () => {
    const begun = await beginSignup();
    const key = deviceKey();
    const result = await finishSignup({
      challengeId: begun.challengeId,
      registration: { id: "bogus", rawId: "bogus", type: "public-key", response: { clientDataJSON: "e30", attestationObject: "e30", transports: [] }, clientExtensionResults: {} } as never,
      device: { jwk: key.jwk, signature: key.signs(deviceMessage("signup", relyingParty().origin, begun.options.challenge)), label: "Test" },
    });
    expect(result).toMatchObject({ error: expect.any(String) });
    const userId = Buffer.from(begun.options.user.id, "base64url").toString("utf8");
    expect((await admin().auth.admin.getUserById(userId)).data.user).toBeFalsy();
    expect((await admin().from("auth_challenges").select("used_at").eq("id", begun.challengeId).single()).data?.used_at).toBeTruthy();
  });

  it("a device key signed by another key isn't taken", async () => {
    const begun = await beginSignup();
    const key = deviceKey(), other = deviceKey();
    const result = await finishSignup({ challengeId: begun.challengeId, registration: {} as never, device: { jwk: key.jwk, signature: other.signs(deviceMessage("signup", relyingParty().origin, begun.options.challenge)), label: "Test" } });
    expect(result).toMatchObject({ error: expect.any(String) });
  });

  it("a link challenge belongs to the person who started it", async () => {
    const owner = await newUser(), someoneElse = await newUser();
    const begun = await beginLink(owner, "@owner");
    expect(begun.kind).toBe("register"); // no passkey yet: linking makes one
    const key = deviceKey();
    const result = await finishLink(someoneElse, { challengeId: begun.challengeId, response: {} as never, device: { jwk: key.jwk, signature: key.signs(deviceMessage("link", relyingParty().origin, begun.options.challenge)), label: "Test" } });
    expect(result).toMatchObject({ error: expect.stringMatching(/too long/) });
  });
});
