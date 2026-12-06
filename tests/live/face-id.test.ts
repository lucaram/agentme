/**
 * Face ID for important changes and the app lock, against the local database. The signed-in session is
 * simulated (its token's session id and user); the passkey check itself is @simplewebauthn's.
 * Isolated users, deleted afterwards.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { admin, dbUp } from "./env";
import { DEVICE_LOGIN_DOMAIN } from "@/lib/signin/emails";

const session = vi.hoisted(() => ({ sessionId: "", userId: "", amr: [] as { method: string; timestamp: number }[] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { session_id: session.sessionId, sub: session.userId, amr: session.amr } } }) } }),
}));
const { APP_LOCK_IDLE_MS, FACE_ID_WINDOW_MS, FIRST_FACE_ID_WINDOW_MS, SIGN_IN_AGAIN, appLocked, beginStepUp, finishStepUp, firstFaceIdBlocked, needsFaceId, recordFaceId, setAppLock } = await import("@/lib/signin/face-id");

const made: string[] = [];
const person = async (opts: { passkey?: boolean } = {}) => {
  const id = crypto.randomUUID();
  const { error } = await admin().auth.admin.createUser({ id, email: `${id}@${DEVICE_LOGIN_DOMAIN}`, email_confirm: true });
  if (error) throw error;
  made.push(id);
  if (opts.passkey !== false) await admin().from("passkeys").insert({ user_id: id, credential_id: `cred-${crypto.randomUUID()}`, public_key: "A".repeat(40), name: "Test passkey" });
  return id;
};
const signedInAs = (userId: string, method = "otp", msAgo = 0) => {
  session.userId = userId; session.sessionId = crypto.randomUUID();
  session.amr = [{ method, timestamp: Math.floor((Date.now() - msAgo) / 1000) }];
  return session.sessionId;
};
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

afterAll(async () => { for (const id of made) await admin().auth.admin.deleteUser(id); });

describe.skipIf(!dbUp)("Face ID for important changes", () => {
  it("an account without Face ID isn't asked (it has nothing to confirm with)", async () => {
    signedInAs(await person({ passkey: false }));
    expect(await needsFaceId()).toBeNull();
  });

  it("asked until Face ID in this session; then not again for a few minutes", async () => {
    const userId = await person();
    const sessionId = signedInAs(userId);
    expect(await needsFaceId()).toMatchObject({ faceId: true });
    await recordFaceId(sessionId, userId);
    expect(await needsFaceId()).toBeNull();
    await admin().from("face_id_checks").update({ verified_at: ago(2 * 60_000) }).eq("session_id", sessionId);
    expect(await needsFaceId()).toBeNull();
    expect(await needsFaceId(60_000)).toMatchObject({ faceId: true }); // vouching for someone: every time
    await admin().from("face_id_checks").update({ verified_at: ago(FACE_ID_WINDOW_MS + 1000) }).eq("session_id", sessionId);
    expect(await needsFaceId()).toMatchObject({ faceId: true });
  });

  it("a check belongs to its session and its person", async () => {
    const userId = await person(), other = await person();
    const sessionId = signedInAs(userId);
    await recordFaceId(sessionId, other); // the same session id, someone else's check
    expect(await needsFaceId()).toMatchObject({ faceId: true });
    signedInAs(userId); // another session of the same person
    expect(await needsFaceId()).toMatchObject({ faceId: true });
  });

  it("Face ID started in one session can't be finished in another", async () => {
    const userId = await person();
    signedInAs(userId);
    const begun = await beginStepUp();
    if ("error" in begun) throw new Error(begun.error);
    signedInAs(userId);
    expect(await finishStepUp({ challengeId: begun.challengeId, response: {} as never })).toMatchObject({ error: expect.stringMatching(/too long/) });
  });
});

describe.skipIf(!dbUp)("setting up the first Face ID", () => {
  it("only just after signing in with the password", async () => {
    const userId = await person({ passkey: false });
    signedInAs(userId, "password", 60_000);
    expect(await firstFaceIdBlocked()).toBeNull();
    signedInAs(userId, "password", FIRST_FACE_ID_WINDOW_MS + 60_000); // an old session (an unattended laptop)
    expect(await firstFaceIdBlocked()).toEqual({ error: SIGN_IN_AGAIN });
    signedInAs(userId, "otp"); // a fresh session without the password (e.g. switching to a business)
    expect(await firstFaceIdBlocked()).toEqual({ error: SIGN_IN_AGAIN });
  });

  it("with Face ID already set up, that's asked instead (not the password)", async () => {
    signedInAs(await person(), "otp", FIRST_FACE_ID_WINDOW_MS * 3);
    expect(await firstFaceIdBlocked()).toBeNull();
  });
});

describe.skipIf(!dbUp)("the app lock", () => {
  it("off unless turned on; turning it on needs Face ID (and an account with it)", async () => {
    const noFaceId = await person({ passkey: false });
    signedInAs(noFaceId);
    expect(await setAppLock(noFaceId, true)).toMatchObject({ error: expect.stringMatching(/Set up Face ID/) });
    const userId = await person();
    const sessionId = signedInAs(userId);
    expect(await appLocked(userId)).toBe(false);
    expect(await setAppLock(userId, true)).toMatchObject({ faceId: true });
    await recordFaceId(sessionId, userId);
    expect(await setAppLock(userId, true)).toEqual({ ok: true });
    expect(await appLocked(userId)).toBe(false); // just confirmed here
  });

  it("locked in a new session, and again after 15 minutes away; each visit keeps it open", async () => {
    const userId = await person();
    const first = signedInAs(userId);
    await recordFaceId(first, userId);
    expect(await setAppLock(userId, true)).toEqual({ ok: true });
    signedInAs(userId);
    expect(await appLocked(userId)).toBe(true); // a new session: Face ID first
    session.sessionId = first;
    await admin().from("face_id_checks").update({ active_at: ago(5 * 60_000) }).eq("session_id", first);
    expect(await appLocked(userId)).toBe(false);
    expect(Date.now() - Date.parse((await admin().from("face_id_checks").select("active_at").eq("session_id", first).single()).data!.active_at)).toBeLessThan(10_000);
    await admin().from("face_id_checks").update({ active_at: ago(APP_LOCK_IDLE_MS + 1000) }).eq("session_id", first);
    expect(await appLocked(userId)).toBe(true);
  });
});
