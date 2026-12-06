import "server-only";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Passwords are retired. Email accounts that haven't set up Face ID sign in with their password one last time,
 * then must set it up before AGENTME opens (their password is deleted the moment they do: see the
 * retire_passwords migration). New accounts are made with Face ID only.
 *
 * Demo accounts are the exception, on a development computer only: …@agentme.test (a domain nobody can own)
 * still sign up and in with a password there, so local testing and the e2e tests work as before. A production
 * build never allows it.
 */

export const DEMO_DOMAIN = "agentme.test";

/** The development server (npm run dev: local testing, e2e), never a production build. */
export const demoPasswords = () => process.env.NODE_ENV === "development";

export const isDemoEmail = (email: string | null | undefined) => Boolean(email?.trim().toLowerCase().endsWith(`@${DEMO_DOMAIN}`));

/** A demo account on a development computer: its password still works and it isn't asked for Face ID. */
export const demoAccount = (email: string | null | undefined) => demoPasswords() && isDemoEmail(email);

/** Signed in with an email and password, and no Face ID yet: it comes first (demo accounts excepted). */
export async function mustSetUpFaceId(personId: string, signInEmail: string | null | undefined): Promise<boolean> {
  if (!signInEmail || demoAccount(signInEmail)) return false;
  const { count } = await adminClient().from("passkeys").select("id", { count: "exact", head: true }).eq("user_id", personId);
  return !count;
}
