/**
 * Passwords retired, against the local database: an account with Face ID (or made without an email) never has
 * a working password, whatever sets one (an admin call, or the person through Supabase's own "update user");
 * an email account's password goes the moment it sets up Face ID; demo accounts (…@agentme.test) keep theirs.
 * And who must set up Face ID before AGENTME opens. Isolated users, deleted afterwards.
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { admin, dbUp } from "./env";
import { DEVICE_LOGIN_DOMAIN } from "@/lib/signin/emails";
import { demoAccount, mustSetUpFaceId } from "@/lib/signin/passwords";

const made: string[] = [];
const password = "a-good-password-1";
const client = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
const account = async (email: string) => {
  const { data, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  made.push(data.user.id);
  return data.user.id;
};
const addFaceId = (userId: string) => admin().from("passkeys").insert({ user_id: userId, credential_id: `cred-${crypto.randomUUID()}`, public_key: "A".repeat(40), name: "Test passkey" });
const signsIn = async (email: string, pw = password) => !(await client().auth.signInWithPassword({ email, password: pw })).error;
const tag = () => crypto.randomUUID().slice(0, 8);

afterEach(() => { vi.unstubAllEnvs(); });
afterAll(async () => { for (const id of made) await admin().auth.admin.deleteUser(id); });

describe.skipIf(!dbUp)("passwords, retired", () => {
  it("an account made with Face ID never gets a working password, whoever sets it", async () => {
    const email = `${crypto.randomUUID()}@${DEVICE_LOGIN_DOMAIN}`;
    const id = await account(email); // an admin call with a password: it doesn't stick
    expect(await signsIn(email)).toBe(false);
    await admin().auth.admin.updateUserById(id, { password: "another-password-2" });
    expect(await signsIn(email, "another-password-2")).toBe(false);
  });

  it("an email account signs in with its password until it sets up Face ID; then the password is gone for good", async () => {
    const email = `old-${tag()}@example.test`;
    const id = await account(email);
    const session = client();
    expect((await session.auth.signInWithPassword({ email, password })).error).toBeNull(); // one last time
    await addFaceId(id);
    expect(await signsIn(email)).toBe(false);
    // Someone with that session sets a new password through Supabase directly: it doesn't stick either.
    await session.auth.updateUser({ password: "attacker-chosen-3" });
    expect(await signsIn(email, "attacker-chosen-3")).toBe(false);
  });

  it("demo accounts (@agentme.test) keep their password, Face ID or not", async () => {
    const email = `demo-${tag()}@agentme.test`;
    const id = await account(email);
    await addFaceId(id);
    expect(await signsIn(email)).toBe(true);
  });
});

describe.skipIf(!dbUp)("Face ID before anything else", () => {
  it("an email account without Face ID must set it up; with it, or without an email, it isn't asked", async () => {
    const email = `gate-${tag()}@example.test`;
    const id = await account(email);
    expect(await mustSetUpFaceId(id, email)).toBe(true);
    await addFaceId(id);
    expect(await mustSetUpFaceId(id, email)).toBe(false);
    expect(await mustSetUpFaceId(crypto.randomUUID(), null)).toBe(false); // made with Face ID: no email
  });

  it("demo accounts are exempt on a development computer only", async () => {
    const email = `demo-${tag()}@agentme.test`;
    const id = await account(email);
    vi.stubEnv("NODE_ENV", "production");
    expect(demoAccount(email)).toBe(false);
    expect(await mustSetUpFaceId(id, email)).toBe(true);
    vi.stubEnv("NODE_ENV", "development");
    expect(demoAccount(email)).toBe(true);
    expect(demoAccount("someone@example.com")).toBe(false);
    expect(await mustSetUpFaceId(id, email)).toBe(false);
  });
});
