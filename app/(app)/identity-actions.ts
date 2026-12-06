"use server";
import { prepareAvatar } from "@/lib/profile/avatar-server";

import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/auth";
import { createBusinessFor, realPerson, switchTo } from "@/lib/identities";
import { describeRetry, hit } from "@/lib/limits";
import { adminClient } from "@/lib/supabase/admin";
import { allowLocal } from "@/lib/business/fetch";
import { normaliseSite } from "@/lib/business/site";
import { attachWebsite } from "@/lib/business/site-setup";
import { keepSiteImages } from "@/lib/business/site-images";
import { realEmail } from "@/lib/signin/emails";
import { getOrCreateMyAgentConversation } from "@/lib/data/chat";

/** Header switcher: act as your personal identity or one of your businesses. */
export async function switchIdentityAction(targetAgentId: string): Promise<{ error?: string }> {
  const { user, agent } = await requireAgent();
  const result = await switchTo(user, agent, targetAgentId);
  if (!result.ok) return { error: result.error };
  redirect("/chats");
}

export type AddBusinessState = { error?: string } | undefined;

/** "Add a business": a separate identity you manage, then switch into it. */
export async function addBusinessAction(_prev: AddBusinessState, form: FormData): Promise<AddBusinessState> {
  const { user, agent } = await requireAgent();
  if (user.isAnonymous || agent.guest) return { error: "Save your account first (Settings), then add your business." };
  const person = await realPerson(user, agent);
  if (!person) return { error: "Please log in again." };
  // "Have a website?" (the only detail asked here; the rest is added in My Business): checked before anything is created.
  const website = String(form.get("website") ?? "").trim();
  let siteUrl: string | null = null;
  if (website) {
    const site = normaliseSite(website, { allowLocal: allowLocal() });
    if (!site.ok) return { error: `Website: ${site.error}` };
    siteUrl = site.url.toString();
  }
  const limit = await hit("businessesPerPerson", person);
  if (!limit.allowed) return { error: `You've added several businesses recently. Try again in ${describeRetry(limit.retryAfterSeconds)}.` };
  let avatarImage: Buffer | null;
  try { avatarImage = await prepareAvatar(form, user.actorId ?? user.id); } catch (error) { return { error: error instanceof Error ? error.message : "Couldn't prepare your avatar." }; }
  const created = await createBusinessFor(person, {
    avatarImage,
    name: String(form.get("name") ?? ""),
    handle: String(form.get("handle") ?? ""),
    avatar: String(form.get("avatar") ?? ""),
    about: "",
    website,
  });
  if (!created.ok) return { error: created.error };
  // The website's own logo and banner, if kept at "Fill in from it" (fetched again here, never taken from the form).
  if (siteUrl) await keepSiteImages(created.agentId, person, siteUrl, form, Boolean(avatarImage));
  // The website is read in the background; the person reviews it as the business.
  let reading = false;
  if (website) {
    const { data } = await adminClient().auth.admin.getUserById(person);
    // A device-key account has no real email (its server-only address proves nothing).
    const email = realEmail(data.user?.email);
    reading = (await attachWebsite(created.agentId, website, { email, emailConfirmed: Boolean(email && data.user?.email_confirmed_at) })).ok;
  }
  const switched = await switchTo(user, agent, created.agentId);
  if (!switched.ok) redirect("/chats");
  if (website && !reading) redirect(`/business?welcome=1&website=${encodeURIComponent(website)}&website_error=1`);
  const { data: business } = await adminClient().from("agents").select("owner_id").eq("id", created.agentId).single();
  if (!business) redirect("/business");
  const conv = await getOrCreateMyAgentConversation(business.owner_id);
  redirect(`/chats/${conv.id}`);
}
