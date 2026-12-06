import { Avatar } from "@/components/Avatar";
import { requireAgent } from "@/lib/auth";
import { PresenceBadge } from "@/components/presence/PresenceBadge";
import { VerifiedBadge } from "@/components/business/VerifiedBadge";
import { createClient } from "@/lib/supabase/server";
import { ActionButton } from "@/components/ActionButton";
import { openAgentChat, requestContact } from "../actions";
import Link from "next/link";
import { FindPeople } from "./FindPeople";
import { PeopleTabs } from "@/components/PeopleTabs";
import { ContactList } from "./ContactList";
import { loadContactList } from "@/lib/people/imports";
import { personalLink } from "@/lib/people/links";
import { maskEmail } from "@/lib/people/normalise";
import { AgentName } from "@/components/AgentName";
import { Fold } from "@/components/Fold";
import { coversOf } from "@/lib/business/cover-server";

/** Problems coming back from Gmail / Outlook. */
function syncNotice(synced: unknown): string | null {
  if (synced === "cancelled") return "Nothing was shared: access wasn't allowed.";
  if (synced === "limit") return "You've checked a lot of contacts today. Try again tomorrow.";
  if (synced === "error") return "We couldn't read your contacts. Please try again.";
  return null;
}

export default async function DiscoverPage({ searchParams }: PageProps<"/discover">) {
  const { user, agent } = await requireAgent();
  const { q, synced } = await searchParams;
  const notice = syncNotice(synced);
  // Only letters, digits, spaces and a few name characters: keeps the PostgREST filter well-formed.
  const query = (typeof q === "string" ? q : "").trim().replace(/^@/, "").replace(/[^\p{L}\p{N}_ .'-]/gu, "").slice(0, 40);
  const supabase = await createClient();

  let results: { id: string; handle: string; display_name: string; avatar: string; type: string; bio: string | null; verified_domain: string | null }[] = [];
  let covers = new Map<string, string>();
  if (query) {
    // Escape LIKE wildcards in user input.
    const pattern = `%${query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const { data } = await supabase
      .from("agents")
      .select("id, handle, display_name, avatar, type, bio, verified_domain")
      .or(`handle.ilike.${pattern},display_name.ilike.${pattern}`)
      .neq("id", agent.id)
      .eq("guest", false)
      .limit(20);
    results = data ?? [];
    // A business's banner (My Business → Public page & sharing) heads its result.
    covers = await coversOf(results.filter((a) => a.type === "business").map((a) => a.id));
  }
  const { data: contacts } = await supabase.from("contacts").select("requester_agent, addressee_agent, status");
  const [list, { data: ids }] = await Promise.all([loadContactList(agent.id), supabase.from("agent_identifiers").select("kind, hint")]);
  const hint = (kind: string) => ids?.find((i) => i.kind === kind)?.hint ?? null;
  const statusOf = (id: string) =>
    contacts?.find((c) => c.requester_agent === id || c.addressee_agent === id)?.status ?? null;

  return (
    <div className="space-y-4">
      <PeopleTabs active="find" />
      {/* Sections start closed; an explicit search opens its results. */}
      <div className="space-y-3">
        {!agent.guest && (
          <Fold
            name="find-sections"
            icon="📇"
            title="Find people you know"
            testId="fold-find-known"
            summary="From your contacts, or a few emails or numbers. You choose who to add."
          >
            <div className="space-y-2 px-5 py-5 sm:px-6" aria-label="Find people you know">
              <p className="text-sm text-muted">🔒 You choose who to add. Your contacts are only used to show you this list, then deleted.</p>
              {notice && (
                <p className="text-sm text-danger" role="alert">
                  {notice}
                </p>
              )}
              {list ? (
                <ContactList list={list} myLink={personalLink(agent.handle)} myName={agent.display_name} />
              ) : (
                <FindPeople
                  sources={(agent.contact_sources ?? {}) as Record<string, string>}
                  unsupported={synced === "unsupported" ? (user.email?.split("@")[1] ?? "your email") : null}
                />
              )}
            </div>
          </Fold>
        )}

        <Fold
          name="find-sections"
          icon="🔍"
          title="Find anyone on AGENTME"
          testId="fold-search"
          open={Boolean(query)}
          summary={query ? `${results.length} ${results.length === 1 ? "result" : "results"} for “${query}”` : "By name or @address: people and businesses"}
        >
          <div className="space-y-3 px-5 py-5 sm:px-6">
            <form className="flex gap-2" role="search">
              <input className="input" name="q" defaultValue={query} placeholder="Search by name or @address" aria-label="Search agents" />
              <button className="btn-primary">Search</button>
            </form>
            {query && results.length === 0 && <p className="text-sm text-muted">No agents found for “{query}”.</p>}
          </div>
          <ul className="divide-y divide-border border-t border-border empty:hidden">
            {results.map((a) => {
              const status = statusOf(a.id);
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-3 sm:px-6">
                  {covers.get(a.id) && (
                    <AgentName agent={a} className="block basis-full">
                      {/* eslint-disable-next-line @next/next/no-img-element -- served by our own route, already sized */}
                      <img src={covers.get(a.id)} alt={`${a.display_name}'s banner`} loading="lazy" className="aspect-[3/1] w-full max-w-md rounded-xl object-cover" data-testid="discover-cover" />
                    </AgentName>
                  )}
                  <AgentName agent={a} className="text-2xl"><Avatar value={a.avatar} business={a.type === "business"} /></AgentName>
                  <span className="min-w-0 flex-1">
                    <AgentName agent={a} className="block font-medium" pageHint>{a.display_name}</AgentName>
                    <PresenceBadge agentId={a.id} business={a.type === "business"} />
                    <span className="block text-xs text-muted">@{a.handle}{a.type === "business" ? ` · Business${a.bio ? ` · ${a.bio}` : ""}` : ""}</span>
                    {a.type === "business" && <VerifiedBadge domain={a.verified_domain} className="mt-1" />}
                  </span>
                  <span className="flex gap-2">
                    {a.type === "business" && <ActionButton action={openAgentChat.bind(null, a.id)} label="Ask agent" />}
                    {status === "accepted" ? (
                      <span className="text-xs text-muted">Contact</span>
                    ) : status === "pending" ? (
                      <span className="text-xs text-muted">Requested</span>
                    ) : status === "blocked" ? null : (
                      <ActionButton action={requestContact.bind(null, a.handle)} label="Add contact" variant="btn-primary" />
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </Fold>

        {!agent.guest && (
          <Fold name="find-sections" icon="👀" title="How friends can find you" testId="fold-findable" summary={!agent.discoverable ? "Nobody: you're hidden" : [user.email && user.emailConfirmed ? `✉️ ${maskEmail(user.email)} ✓` : "✉️ email not verified", hint("phone") ? `📱 ${hint("phone")} ✓` : "📱 no phone yet"].join(" · ")}>
            <div className="space-y-3 px-5 py-5 sm:px-6">
              <p className="text-sm text-muted">People who have your email or number in their contacts can find you. Your details are never shown to them.</p>
              <div className="flex flex-wrap gap-2 text-sm">
                {!agent.discoverable ? (
                  <Link href="/settings/privacy#find-me" className="rounded-full border border-dashed border-border px-3 py-1 text-muted hover:bg-accent-soft">
                    🙈 Nobody: you&apos;re hidden (change)
                  </Link>
                ) : user.email && user.emailConfirmed ? (
                  <span className="rounded-full bg-accent-soft px-3 py-1" data-testid="findable-email">✉️ {maskEmail(user.email)} ✓</span>
                ) : (
                  <span className="rounded-full border border-dashed border-border px-3 py-1 text-muted">✉️ Email not verified yet</span>
                )}
                {!agent.discoverable ? null : hint("phone") ? (
                  <span className="rounded-full bg-accent-soft px-3 py-1">📱 {hint("phone")} ✓</span>
                ) : (
                  <Link href="/settings/privacy#find-me" className="rounded-full border border-dashed border-accent px-3 py-1 text-accent hover:bg-accent-soft">
                    📱 Add your phone number
                  </Link>
                )}
              </div>
            </div>
          </Fold>
        )}
      </div>
    </div>
  );
}
