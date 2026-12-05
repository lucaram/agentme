import Link from "next/link";
import { TestMyAgent } from "./TestMyAgent";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { LIFESTYLE_TOPICS, TOPICS } from "@/lib/profile/topics";
import { SettingsCard } from "@/components/SettingsCard";
import { AwayCard, CustomTopics, TopicCard } from "./TopicCards";
import { SavedTips } from "../SavedTips";
import { Fold } from "@/components/Fold";
import { OpenFromHash } from "@/components/OpenFromHash";

type Row = { category: string; value: string; disclosure: string; label: string; expires_at: string | null };

/** "What your agent knows about you": topics and who sees each ("Test your agent" shows what a contact's agent would get). */
export default async function AboutYouPage() {
  const { agent } = await requireAgent();
  if (agent.type !== "personal") redirect("/business");
  const supabase = await createClient();
  const now = new Date().toISOString();
  // RLS: your own entries. Expired ones ("away until" a past date) are left out.
  const [{ data }, { data: tips }] = await Promise.all([
    supabase.from("agent_facts").select("category, value, disclosure, label, expires_at").or(`expires_at.is.null,expires_at.gt.${now}`).order("updated_at"),
    supabase.from("agent_tips").select("id, topic, tip, disclosure").order("created_at", { ascending: false }),
  ]);
  const rows = (data ?? []) as Row[];
  const get = (category: string) => rows.find((r) => r.category === category && !r.label);
  const away = get("away");
  const custom = rows.filter((r) => r.category === "custom");
  // What's in Lifestyle at a glance: what's filled in (and who sees it), and how many are left to add.
  const filledLifestyle = LIFESTYLE_TOPICS.filter((t) => get(t.key)?.value);
  const leftToAdd = LIFESTYLE_TOPICS.length - filledLifestyle.length;
  const toAdd = LIFESTYLE_TOPICS.filter((t) => !get(t.key)?.value).map((t) => t.short);
  const lifestyleSummary = filledLifestyle.length ? (
    <>
      {filledLifestyle.map((t) => `${t.title} ${t.alwaysPrivate || get(t.key)!.disclosure !== "contacts" ? "🔒" : "👥"}`).join(" · ")}
      {leftToAdd > 0 && <> · <span className="text-accent">＋ Add {toAdd.join(", ")}</span></>}
    </>
  ) : "";


  return (
    <div className="space-y-5">
      <OpenFromHash />
      <Link href="/settings" className="text-sm text-accent">‹ Settings</Link>
      <div>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="text-lg font-semibold">What your agent knows about you</h1>
          <TestMyAgent />
        </div>
        <div className="mt-1 space-y-0.5 text-xs text-muted" data-testid="sharing-legend">
          <p>Choose who can see each topic:</p>
          <p>👥 My contacts&apos; agents - Shared only when a plan needs it</p>
          <p>🔒 Only my agent - Private, never shared with anyone</p>
        </div>
      </div>

      <section className="space-y-2" aria-label="Topics">
        <TopicCard topic={TOPICS.find((topic) => topic.key === "availability")!} initialValue={get("availability")?.value ?? ""} initialShare={get("availability")?.disclosure === "contacts"} />
        <AwayCard current={away ? { until: away.expires_at!.slice(0, 10), text: away.value } : null} currentShare={away?.disclosure === "contacts"} minDate={now.slice(0, 10)} />
        {/* Lifestyle: a card with its five topics inside (as My Business groups its cards). */}
        <SettingsCard id="lifestyle" icon="🌿" title="Lifestyle" testId="topic-lifestyle" value={lifestyleSummary} addLabel="＋ Add food, hobbies, budget and more">
          <p className="text-sm text-muted">Food, interests, location, budget and practical needs.</p>
          <section className="space-y-2" aria-label="Lifestyle topics" data-testid="lifestyle-topics">
            {LIFESTYLE_TOPICS.map((topic) => <TopicCard key={topic.key} topic={topic} initialValue={get(topic.key)?.value ?? ""} initialShare={get(topic.key)?.disclosure === "contacts"} />)}
          </section>
        </SettingsCard>
        <Fold id="saved-tips" name="topics" testId="topic-saved-tips" icon="💡" title="Saved tips" summary={tips?.length ? `${tips.length} ${tips.length === 1 ? "tip" : "tips"} · ${tips.filter((x) => x.disclosure === "contacts").length} shared with your contacts' agents` : <span className="text-accent">＋ Add a tip, e.g. a good plumber</span>}>
          <div className="space-y-3 px-5 py-4 sm:px-6">
            <p className="text-sm text-muted">Recommendations for your agent, with sharing you control.</p>
            <p className="text-sm text-muted">Choose who can see each tip. Only tips shared with contacts can answer their matching recommendation requests automatically.</p>
            <SavedTips tips={tips ?? []} />
          </div>
        </Fold>
        <TopicCard topic={TOPICS.find((topic) => topic.key === "notes")!} initialValue={get("notes")?.value ?? ""} initialShare={false} />
      </section>

      <section className="space-y-2" aria-label="Your own topics">
        <h2 className="text-sm font-semibold text-muted">Your own topics</h2>
        <CustomTopics topics={custom.map((c) => ({ label: c.label, value: c.value, share: c.disclosure === "contacts" }))} />
      </section>
    </div>
  );
}
