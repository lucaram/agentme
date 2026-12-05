"use server";

import { requireAgent } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { searchBusinesses } from "@/lib/social/businesses";

/** One result: a page to open, or a contact to start a chat with. */
export type SearchHit = { key: string; name: string; icon: string; detail: string; href?: string; openDmWith?: string; presenceAgent?: string; business?: boolean };
export type SearchSection = { title: string; hits: SearchHit[] };
export type SearchScope = "chats" | "contacts" | "groups" | "communities";

/** Results per section: more for the tab you're on, a few for the rest. */
const LIMIT = 8;
const OTHERS = 4;
const members = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "member" : "members"}`;

/** The order sections appear in, after the current tab's own sections. */
const ORDER = ["Chats", "Contacts", "Your groups", "Your communities", "Businesses", "Public communities"] as const;
type Title = (typeof ORDER)[number];
/** What each tab is about: its sections come first. */
const FIRST: Record<SearchScope, Title[]> = {
  chats: ["Chats"],
  contacts: ["Contacts", "Businesses"],
  groups: ["Your groups"],
  communities: ["Your communities", "Public communities"],
};

/** Searching for people you don't know yet happens in Discover, which respects "Let people find me". */
const FIND_ON_AGENTME = "Find on AGENTME";

/**
 * The header search: the same everywhere (chats, contacts, groups, communities
 * and businesses), with the tab you're on deciding which results come first.
 * Everything is read with the user's own session, so RLS limits it to what they
 * can already see (private communities you're not in never appear; member lists
 * stay private). People who aren't your contacts never appear: the last row
 * offers Discover instead.
 */
export async function searchAction(scope: SearchScope, raw: string): Promise<SearchSection[]> {
  const { user, agent } = await requireAgent();
  const typed = String(raw ?? "").trim().slice(0, 60);
  const q = typed.replace(/^@/, "").toLowerCase();
  if (!q) return [];
  const supabase = await createClient();
  const has = (...texts: (string | null | undefined)[]) => texts.some((t) => t?.toLowerCase().includes(q));
  const first = new Set<string>(FIRST[scope]);
  const cap = (title: Title) => (first.has(title) ? LIMIT : OTHERS);

  const [{ data: conversations }, { data: agents }, { data: contacts }, { data: communities }, { data: memberships }] = await Promise.all([
    supabase.from("conversations").select("id, kind, title, description, avatar, target_agent, community_id, conversation_members(user_id)"),
    supabase.from("agents").select("id, owner_id, handle, display_name, avatar, type"),
    supabase.from("contacts").select("requester_agent, addressee_agent").eq("status", "accepted"),
    supabase.from("communities").select("id, name, description, avatar, visibility"),
    supabase.from("community_members").select("community_id").eq("user_id", user.id),
  ]);
  const byOwner = new Map((agents ?? []).map((a) => [a.owner_id, a]));
  const byId = new Map((agents ?? []).map((a) => [a.id, a]));
  const communityById = new Map((communities ?? []).map((c) => [c.id, c]));
  const othersIn = (c: { conversation_members: { user_id: string }[] }) =>
    c.conversation_members.filter((m) => m.user_id !== user.id).map((m) => byOwner.get(m.user_id)).filter((a) => a !== undefined);
  const dmWith = new Map<string, string>();
  for (const c of conversations ?? []) {
    const others = othersIn(c);
    if (c.kind === "dm" && others.length === 1) dmWith.set(others[0].id, c.id);
  }

  // ---------------- contacts: a business opens its page (booking buttons, "Ask us anything"); a person opens your chat
  const contactHits = (skip: Set<string>, limit: number) =>
    (contacts ?? [])
      .map((row) => byId.get(row.requester_agent === agent.id ? row.addressee_agent : row.requester_agent))
      .filter((o) => o !== undefined && has(o.display_name, o.handle) && !skip.has(o.id))
      .map((o) => o!)
      .sort((a, b) => a.display_name.localeCompare(b.display_name))
      .slice(0, limit)
      .map<SearchHit>((o) => {
        if (o.type === "business") return { key: o.id, name: o.display_name, icon: o.avatar, detail: `@${o.handle} · Business`, href: `/u/${o.handle}`, presenceAgent: o.id, business: true };
        const chatId = dmWith.get(o.id);
        return { key: o.id, name: o.display_name, icon: o.avatar, detail: `@${o.handle} · Contact`, presenceAgent: o.id, ...(chatId ? { href: `/chats/${chatId}` } : { openDmWith: o.id }) };
      });

  // ---------------- chats: direct messages, My Agent, agent chats and community channels (groups have their own section)
  const chats: (SearchHit & { order: number; withAgent?: string })[] = [];
  for (const c of conversations ?? []) {
    const others = othersIn(c);
    if (c.kind === "my_agent") {
      if (has("my agent", agent.handle)) chats.push({ key: c.id, name: "My Agent", icon: agent.avatar, detail: "Your agent", href: `/chats/${c.id}`, order: 1 });
    } else if (c.kind === "agent_chat") {
      const target = c.target_agent ? byId.get(c.target_agent) : undefined;
      if (has(target?.display_name, target?.handle)) {
        chats.push({ key: c.id, name: `${target?.display_name ?? "Agent"} · agent`, icon: target?.avatar ?? "🤖", detail: "Agent chat", href: `/chats/${c.id}`, order: 1, ...(target?.type === "business" ? { presenceAgent: target.id, business: true } : {}) });
      }
    } else if (c.kind === "channel") {
      const community = communityById.get(c.community_id ?? "");
      if (has(community?.name, c.title)) {
        chats.push({ key: c.id, name: `${community?.name ?? "Community"} · ${c.title}`, icon: community?.avatar ?? "🏟️", detail: "Community chat", href: `/chats/${c.id}`, order: 1 });
      }
    } else if (c.kind !== "group" && has(c.title, ...others.map((o) => o.display_name), ...others.map((o) => o.handle))) {
      chats.push({
        key: c.id,
        name: c.title ?? others.map((o) => o.display_name).join(", "),
        icon: others[0]?.avatar ?? "💬",
        detail: others[0] ? `@${others[0].handle}` : "Direct message",
        ...(others[0] ? { presenceAgent: others[0].id, business: others[0].type === "business" } : {}),
        href: `/chats/${c.id}`,
        order: 0,
        withAgent: c.kind === "dm" && others.length === 1 ? others[0].id : undefined,
      });
    }
  }
  chats.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

  // A contact and their chat aren't both listed: on Contacts the contact stays, elsewhere the chat does.
  let contactsFound: SearchHit[];
  let shownChats: typeof chats;
  if (scope === "contacts") {
    contactsFound = contactHits(new Set(), cap("Contacts"));
    const listed = new Set(contactsFound.map((h) => h.key));
    shownChats = chats.filter((c) => !c.withAgent || !listed.has(c.withAgent)).slice(0, cap("Chats"));
  } else {
    shownChats = chats.slice(0, cap("Chats"));
    contactsFound = contactHits(new Set(shownChats.map((c) => c.withAgent).filter((id) => id !== undefined)), cap("Contacts"));
  }

  // ---------------- your groups: by name, description or a member's name/@handle
  const groups = (conversations ?? [])
    .filter((c) => c.kind === "group")
    .filter((c) => {
      const others = othersIn(c);
      return has(c.title, c.description, ...others.map((o) => o.display_name), ...others.map((o) => o.handle));
    })
    .sort((a, b) => (a.title ?? "").localeCompare(b.title ?? ""))
    .slice(0, cap("Your groups"))
    .map<SearchHit>((c) => ({ key: c.id, name: c.title ?? "Group", icon: c.avatar ?? "👥", detail: `Group · ${members(c.conversation_members.length)}`, href: `/chats/${c.id}` }));

  // ---------------- communities: yours, then public ones to join
  const mine = new Set((memberships ?? []).map((m) => m.community_id));
  const matching = (communities ?? []).filter((c) => has(c.name, c.description));
  const { data: counts } = matching.length ? await supabase.rpc("community_member_counts", { p_ids: matching.map((c) => c.id) }) : { data: [] };
  const size = new Map((counts ?? []).map((r) => [r.community_id, Number(r.members)]));
  const community = (c: (typeof matching)[number], label: string): SearchHit => ({ key: c.id, name: c.name, icon: c.avatar, detail: `${label} · ${members(size.get(c.id) ?? 0)}`, href: `/communities/${c.id}` });
  const yourCommunities = matching.filter((c) => mine.has(c.id)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, cap("Your communities")).map((c) => community(c, "Member"));
  const publicCommunities = matching
    .filter((c) => !mine.has(c.id) && c.visibility === "public")
    .sort((a, b) => (size.get(b.id) ?? 0) - (size.get(a.id) ?? 0))
    .slice(0, cap("Public communities"))
    .map((c) => community(c, "Public"));

  // ---------------- businesses that answer anyone (not only ones you know): tap to open its page
  const businesses = (await searchBusinesses(q, contactsFound.map((h) => h.key))).slice(0, cap("Businesses")).map<SearchHit>((b) => ({
    key: `business-${b.id}`,
    presenceAgent: b.id, business: true,
    name: b.display_name,
    icon: b.avatar,
    detail: `@${b.handle}${b.bio ? ` · ${b.bio}` : ""} · Page ›`,
    href: `/u/${b.handle}`,
  }));

  const found: Record<Title, SearchHit[]> = {
    Chats: shownChats.map((h) => ({ key: h.key, name: h.name, icon: h.icon, detail: h.detail, href: h.href, presenceAgent: h.presenceAgent, business: h.business })),
    Contacts: contactsFound,
    "Your groups": groups,
    "Your communities": yourCommunities,
    Businesses: businesses,
    "Public communities": publicCommunities,
  };
  const titles = [...FIRST[scope], ...ORDER.filter((t) => !first.has(t))];
  return [
    ...titles.map((title) => ({ title, hits: found[title] })).filter((s) => s.hits.length),
    // Last: look for anyone on AGENTME (people who let themselves be found, and businesses) in Discover.
    { title: FIND_ON_AGENTME, hits: [{ key: "find-on-agentme", name: `Find “${typed}” on AGENTME`, icon: "🔎", detail: "People and businesses, by name or @address", href: `/discover?q=${encodeURIComponent(typed)}` }] },
  ];
}
