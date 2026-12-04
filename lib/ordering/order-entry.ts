import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { getOrCreateMyAgentConversation, postMessage } from "@/lib/data/chat";
import { resolveThread } from "@/lib/agents/threads";
import { threadFor, withThread } from "@/lib/agents/thread-context";
import { draftOrder } from "./agent-order";
import { businessArea, businessesNamed, namedBusiness, pickBusiness, wantsToOrder } from "./business-name";

/**
 * Two more ways into an order, with every order still in My Agent:
 * - the chat with a business: "I'd like some chicken" (that business is implied) starts the order in a
 *   My Agent topic, and the chat says where;
 * - My Agent, a business named without its @ ("…from Trattoria"): only when exactly one business you
 *   know matches; several → "Which Trattoria do you mean?"; one you don't know → never an order.
 */
type Buyer = { id: string; owner_id: string; display_name: string; type: string };
type Option = { id: string; handle: string; display_name: string; area: string };

/** Businesses this person knows: contacts, ones they've ordered from, ones they've chatted with. */
async function knownBusinesses(buyer: Buyer): Promise<Set<string>> {
  const db = adminClient();
  const [{ data: contacts }, { data: orders }, { data: chats }] = await Promise.all([
    db.from("contacts").select("requester_agent, addressee_agent").eq("status", "accepted").or(`requester_agent.eq.${buyer.id},addressee_agent.eq.${buyer.id}`).limit(500),
    db.from("orders").select("business_agent_id").eq("buyer_user_id", buyer.owner_id).limit(500),
    db.from("conversations").select("target_agent").eq("kind", "agent_chat").eq("created_by", buyer.owner_id).limit(500),
  ]);
  return new Set([
    ...(contacts ?? []).map((c) => (c.requester_agent === buyer.id ? c.addressee_agent : c.requester_agent)),
    ...(orders ?? []).map((o) => o.business_agent_id),
    ...(chats ?? []).flatMap((c) => (c.target_agent ? [c.target_agent] : [])),
  ]);
}

/** Businesses on AGENTME the name could be (with where they are). */
async function businessesCalled(name: string, selfId: string, among?: string[]): Promise<Option[]> {
  const words = name.split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter((w) => w.length >= 3).slice(0, 4);
  if (!words.length) return [];
  const filter = [...words.map((w) => `handle.ilike.%${w}%`), ...words.map((w) => `display_name.ilike.%${w}%`)].join(",");
  let query = adminClient().from("agents").select("id, handle, display_name, business_info").eq("type", "business").eq("guest", false).neq("id", selfId).or(filter);
  if (among) query = query.in("id", among.slice(0, 500));
  const { data } = await query.limit(among ? 500 : 30);
  return businessesNamed(name, data ?? [])
    .map((b) => ({ id: b.id, handle: b.handle, display_name: b.display_name, area: businessArea((b.business_info as { address?: string } | null)?.address) }))
    // Always in the same order (by name), so "the second" means the same one each time.
    .sort((a, b) => a.display_name.localeCompare(b.display_name) || a.handle.localeCompare(b.handle));
}

const described = (o: Option) => `@${o.handle} (${o.display_name}${o.area ? `, ${o.area}` : ""})`;

/** My Agent, "…from Trattoria" (no @). True when handled (an order, or a question about which business). */
export async function orderByName(opts: { buyer: Buyer; conversationId: string; text: string }): Promise<boolean> {
  if (opts.buyer.type !== "personal" || !wantsToOrder(opts.text)) return false;
  const name = namedBusiness(opts.text);
  if (!name) return false;
  // The businesses you know with that name (all of them, however many others share it).
  const known = await knownBusinesses(opts.buyer);
  const mine = known.size ? await businessesCalled(name, opts.buyer.id, [...known]) : [];
  // Otherwise, ones on AGENTME with that name (only to say how to order by @handle).
  const found = mine.length ? mine : await businessesCalled(name, opts.buyer.id);
  if (!found.length) return false;
  const say = (content: string, metadata: Record<string, unknown>) => postMessage({ conversationId: opts.conversationId, from: "agent", agentId: opts.buyer.id, content, metadata });
  // Exactly one you know: that's the business (the order card shows its name, @handle and area).
  if (mine.length === 1) return draftOrder({ buyer: opts.buyer, conversationId: opts.conversationId, businessHandle: mine[0].handle, text: opts.text });
  // Several you know: which one (your answer continues the order).
  if (mine.length > 1) {
    await say(`Which ${name.replace(/\b\w/g, (c) => c.toUpperCase())} do you mean?\n${mine.slice(0, 6).map((o) => `- ${described(o)}`).join("\n")}\nTell me which (its @handle, name or area).`,
      { kind: "order_which_business", request: opts.text.slice(0, 1500), options: mine.slice(0, 6) });
    return true;
  }
  // None you know: never an order with a stranger by name. Say who's on AGENTME, to order by @handle.
  await say(`I found ${found.length === 1 ? "this business" : "these businesses"} on AGENTME:\n${found.slice(0, 4).map((o) => `- ${described(o)}`).join("\n")}\nTo order, mention the one you mean with its @handle, e.g. "${opts.text.replace(new RegExp(`\\b(from|at)\\s+(the\\s+)?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"), `$1 @${found[0].handle}`)}".`,
    { kind: "order_business_suggestions" });
  return true;
}

/** The answer to "Which Trattoria do you mean?": the order goes on with that business. */
export async function continueBusinessChoice(opts: { buyer: Buyer; conversationId: string; text: string; asked: { request?: string; options?: Option[] } }): Promise<boolean> {
  const options = (opts.asked.options ?? []).filter((o) => o && typeof o.handle === "string");
  if (!opts.asked.request || !options.length || opts.text.trim().length > 120) return false;
  const chosen = pickBusiness(opts.text, options);
  if (!chosen) return false;
  return draftOrder({ buyer: opts.buyer, conversationId: opts.conversationId, businessHandle: chosen.handle, text: opts.asked.request });
}

/**
 * The chat with a business: an order there ("I'd like some chicken", the business implied) starts in a
 * My Agent topic, and the chat says where. False when it isn't an order (the business's agent answers).
 */
export async function orderFromBusinessChat(opts: { userId: string; buyer: Buyer; businessChatId: string; business: { handle: string; type: string }; text: string }): Promise<boolean> {
  if (opts.buyer.type !== "personal" || opts.business.type !== "business" || !opts.text.trim()) return false;
  const myAgent = await getOrCreateMyAgentConversation(opts.userId);
  const thread = await resolveThread({ userId: opts.userId, conversationId: myAgent.id, text: `${opts.text} (@${opts.business.handle})` });
  const started = await withThread({ conversationId: myAgent.id, threadId: thread }, () =>
    draftOrder({ buyer: opts.buyer, conversationId: myAgent.id, businessHandle: opts.business.handle, text: opts.text, echo: { userId: opts.userId } }));
  if (!started) {
    // Not an order: the topic made for it goes (nothing was said in it).
    await adminClient().from("agent_threads").delete().eq("id", thread).eq("owner_id", opts.userId);
    return false;
  }
  await postMessage({ conversationId: opts.businessChatId, from: "human", userId: opts.userId, content: opts.text.slice(0, 4000) });
  await postMessage({
    conversationId: opts.businessChatId, from: "agent", agentId: opts.buyer.id,
    content: `🛒 I've started your order with @${opts.business.handle} in My Agent: you'll choose, approve and pay there.`,
    metadata: { kind: "order_started", href: `/chats/${myAgent.id}?t=${thread}` },
  });
  return true;
}

/** If the last thing your agent asked was "Which Trattoria do you mean?", this answers it. */
export async function continueWhichBusiness(opts: { buyer: Buyer; conversationId: string; text: string }): Promise<boolean> {
  // Only a question asked in this topic (a new request starts afresh, whatever an older topic asked).
  const topic = threadFor(opts.conversationId);
  let query = adminClient().from("messages").select("metadata").eq("conversation_id", opts.conversationId).eq("sender_agent_id", opts.buyer.id);
  if (topic) query = query.eq("thread_id", topic);
  const { data: last } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
  const asked = (last?.metadata ?? {}) as { kind?: string; request?: string; options?: Option[] };
  if (asked.kind !== "order_which_business") return false;
  return continueBusinessChoice({ ...opts, asked });
}
