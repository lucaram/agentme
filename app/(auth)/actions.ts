"use server";

import { redirect } from "next/navigation";
import { restoreIdentityAppearance } from "@/lib/appearance-server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/next-path";
import { getAgentForUser } from "@/lib/data/agents";
import { registerAccountEmail } from "@/lib/people/matching";
import { forgetPerson } from "@/lib/identities";
import { takeDeviceKey } from "@/lib/signin/device-cookie";
import { revokeDeviceKey } from "@/lib/signin/device-login";
import { demoAccount } from "@/lib/signin/passwords";

export type AuthState = { error?: string } | undefined;

const Credentials = z.object({
  email: z.email("Enter a valid email."),
  password: z.string().min(8, "Use at least 8 characters."),
});

/** New accounts are made with Face ID. Only demo accounts (…@agentme.test, on a development computer) use a password. */
export async function signUp(_prev: AuthState, form: FormData): Promise<AuthState> {
  const parsed = Credentials.safeParse({ email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (!demoAccount(parsed.data.email)) return { error: "Create your account with Face ID above. Email and password are for demo accounts (@agentme.test) on a development computer." };
  const supabase = await createClient();
  const { error } = await supabase.auth.signUp(parsed.data);
  if (error) return { error: error.message };
  // e.g. back to the invite link or personal link that sent them here.
  const next = safeNext(form.get("next"), "");
  redirect(next ? `/onboarding?next=${encodeURIComponent(next)}` : "/onboarding");
}

export async function signIn(_prev: AuthState, form: FormData): Promise<AuthState> {
  const parsed = Credentials.extend({ password: z.string().min(1, "Enter your password.") }).safeParse({
    email: form.get("email"),
    password: form.get("password"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const supabase = await createClient();
  // One last time for accounts without Face ID (AGENTME asks for it next); demo accounts as before.
  const { data, error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { error: "Wrong email or password. If you've set up Face ID, sign in with that: your password no longer works." };
  // A fresh login is a fresh person: forget any identity switched into before.
  await forgetPerson();
  // Keep the verified email matchable for "People you know" (only ever mutual).
  const agent = await getAgentForUser(data.user.id);
  if (agent) await registerAccountEmail(agent.id, { email: data.user.email ?? null, emailConfirmed: Boolean(data.user.email_confirmed_at) });
  // Their Personalise choices follow them to this device.
  await restoreIdentityAppearance();
  redirect(safeNext(form.get("next")));
}

export async function signOut() {
  const supabase = await createClient();
  // Logging out forgets this device: the key it signed in with stops working (only if it's this person's own).
  const [{ data }, keyId] = await Promise.all([supabase.auth.getUser(), takeDeviceKey()]);
  const forgot = data.user && keyId && (await revokeDeviceKey(data.user.id, keyId)) ? keyId : null;
  await supabase.auth.signOut({ scope: "local" });
  await forgetPerson();
  // The browser deletes the forgotten key; any other account's key here waits for "Continue as …".
  redirect(`/login?signed-out=1${forgot ? `&forgot=${forgot}` : ""}`);
}
