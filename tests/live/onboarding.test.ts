import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { dbUp, ANON_KEY, SUPABASE_URL } from "./env";
import { onboardingFixture } from "../fixtures/onboarding";
import { BUSINESS_AVATARS, AVATARS } from "@/lib/avatars";
import { TOPICS } from "@/lib/profile/topics";

const auth = vi.hoisted(() => ({ user: { id: "", email: "", emailConfirmed: true, isAnonymous: false } }));
vi.mock("@/lib/auth", () => ({ requireUser: async () => auth.user }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/business/site-setup", () => ({ attachWebsite: vi.fn(async () => ({ ok: true })) }));

describe.skipIf(!dbUp)("onboarding: just a name and @address (plus a business's website), and setup state", () => {
  let f: Awaited<ReturnType<typeof onboardingFixture>>;
  beforeEach(async () => { f = await onboardingFixture(); const user = await f.user(); auth.user = { ...user, emailConfirmed: true, isAnonymous: false }; });
  afterEach(async () => { await f.cleanup(); });
  const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries(values)) data.set(key, value); return data; };

  it("a personal agent from a name and @address alone: nothing about them is saved yet, and the invite is kept", async () => {
    const { createAgent } = await import("@/app/onboarding/actions");
    // Fields an older form (or a crafted request) might send are ignored: details are added later, in Settings.
    await expect(createAgent(undefined, form({ type: "personal", display_name: "New Person", handle: `person_${f.tag}`, avatar: AVATARS[0], availability: "Saturday evenings", notes: "Private condition", next: "/contacts?invite=accepted" }))).rejects.toThrow("redirect:/contacts?invite=accepted");
    const { data: agent } = await f.db.from("agents").select("id").eq("owner_id", auth.user.id).single();
    expect((await f.db.from("agent_facts").select("id").eq("agent_id", agent!.id)).data).toEqual([]);
    const { data: welcome } = await f.db.from("messages").select("content").eq("sender_agent_id", agent!.id);
    expect(welcome?.[0]?.content).toContain("Tell me when you're usually free");
    expect(TOPICS.every((topic) => !topic.shareByDefault)).toBe(true);
  });

  it("a website that can't be used stops sign-up before anything is created", async () => {
    const { createAgent } = await import("@/app/onboarding/actions");
    expect(await createAgent(undefined, form({ type: "business", display_name: "New Business", handle: `biz_${f.tag}`, avatar: BUSINESS_AVATARS[0], website: "not a website" }))).toMatchObject({ error: expect.stringMatching(/^Website:/) });
    expect((await f.db.from("agents").select("id").eq("owner_id", auth.user.id)).data).toEqual([]);
  });

  it("stores a business's website (the one detail asked) without forcing review or losing an invite", async () => {
    const { createAgent } = await import("@/app/onboarding/actions");
    await expect(createAgent(undefined, form({ type: "business", display_name: "New Business", handle: `biz_${f.tag}`, avatar: BUSINESS_AVATARS[0], description: "Ignored now.", website: "cafe.example/menu/", next: "/groups?invitation=join" }))).rejects.toThrow("redirect:/groups?invitation=join");
    const { data: agent } = await f.db.from("agents").select("id,business_info").eq("owner_id", auth.user.id).single();
    expect(agent!.business_info).toEqual({ about: "", faqs: [], website: "https://cafe.example/menu/" });
    expect((await f.db.from("business_managers").select("role").eq("business_agent_id", agent!.id).single()).data?.role).toBe("owner");
    expect((await f.db.from("onboarding_state").select("dismissed_at").eq("user_id", auth.user.id).single()).data).toEqual({ dismissed_at: null });
  });

  it("suggests a valid available address when the obvious one is taken", async () => {
    const { suggestAvailableHandle } = await import("@/app/onboarding/actions");
    const handle = `same_${f.tag}`;
    expect((await f.db.from("agents").insert({ owner_id: auth.user.id, handle, display_name: "Existing", type: "personal" })).error).toBeNull();
    const result = await suggestAvailableHandle(handle);
    expect(result).toMatchObject({ ok: true, handle: `${handle}_2` });
    expect((await suggestAvailableHandle("agent")).handle).toBe("agent_me");
  });

  it("only lets an identity read and dismiss its own setup invitation", async () => {
    const second = await f.user();
    expect((await f.db.from("onboarding_state").insert([{ user_id: auth.user.id }, { user_id: second.id }])).error).toBeNull();
    const own = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
    expect((await own.auth.signInWithPassword({ email: auth.user.email, password: f.password })).error).toBeNull();
    expect((await own.from("onboarding_state").select("user_id")).data).toEqual([{ user_id: auth.user.id }]);
    expect((await own.from("onboarding_state").update({ dismissed_at: new Date().toISOString() }).eq("user_id", second.id).select()).data).toEqual([]);
    expect((await own.from("onboarding_state").update({ dismissed_at: new Date().toISOString() }).eq("user_id", auth.user.id)).error).toBeNull();
    expect((await f.db.from("onboarding_state").select("dismissed_at").eq("user_id", second.id).single()).data?.dismissed_at).toBeNull();
    expect((await own.from("onboarding_state").update({ user_id: second.id }).eq("user_id", auth.user.id)).error).toBeTruthy();
    await own.auth.signOut();
  });
});
