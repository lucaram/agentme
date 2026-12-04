/**
 * Ordering without the @: in the chat with a business (it's implied) the order starts in a My Agent topic
 * and the chat says where; in My Agent, a business named by name is used only when exactly one you know
 * matches, several are a question ("Which Trattoria do you mean?") answered by name or area, and one you
 * don't know is never ordered from. Isolated users and businesses, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/a2a/client", () => ({ sendAgentMessage: vi.fn(async () => ({ ok: true, text: "We open at noon.", data: null, state: "completed", taskId: crypto.randomUUID() })) }));

const middayZone = () => {
  for (let offset = -12; offset <= 14; offset++) {
    const zone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(new Date())) === 12) return zone;
  }
  throw new Error("no midday zone");
};

describe.skipIf(!dbUp)("ordering without the @ (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  const tag = Math.random().toString(36).slice(2, 7);
  const users: string[] = [];
  const biz: Record<string, { id: string; handle: string }> = {};
  beforeAll(async () => {
    f = await planBusinessFixture();
    const zone = middayZone();
    const allWeek = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["10:00", "23:00"]]]));
    const setUp = async (id: string, address: string) => {
      await f.db.from("agents").update({ business_info: { opening_hours: allWeek, address } }).eq("id", id);
      await f.db.from("business_prices").insert({ agent_id: id, group_id: crypto.randomUUID(), kind: "product", category: "Pizza", item: "Margherita", variant: null, description: null, tags: [], price_type: "fixed", price: 8.5, currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null });
      await f.db.from("business_ordering").upsert({ agent_id: id, enabled: true, timezone: zone, notice_minutes: 20 });
      await f.db.from("business_stripe").upsert({ agent_id: id, stripe_account_id: `acct_test${Math.random().toString(36).slice(2, 10)}`, charges_enabled: true, details_submitted: true });
    };
    const make = async (key: string, name: string) => {
      const { data: u, error } = await f.db.auth.admin.createUser({ email: `${key}${tag}@entry.test`, password: "entry-password", email_confirm: true });
      if (error) throw error;
      users.push(u.user.id);
      const { data: a } = await f.db.from("agents").insert({ owner_id: u.user.id, handle: `${key}${tag}`, display_name: name, type: "business", contact_policy: "anyone" }).select("id, handle").single();
      biz[key] = a!;
    };
    // Trattoria Sole: the fixture's business (Luca already has a chat with it).
    biz.sole = { id: f.business.agent.id, handle: f.business.agent.handle };
    await setUp(biz.sole.id, "1 Parliament Street, London SW1A 2AA");
    // Trattoria Brixton: one of Luca's contacts. Trattoria Napoli: a business Luca doesn't know.
    await make("tbrixton", "Trattoria Brixton");
    await make("tnapoli", "Trattoria Napoli");
    await setUp(biz.tbrixton.id, "Brixton Village, London SW9 8PR");
    await setUp(biz.tnapoli.id, "10 Old Compton Street, London W1D 4TF");
    await f.db.from("contacts").insert({ requester_agent: f.luca.agent.id, addressee_agent: biz.tbrixton.id, status: "accepted" });
    await f.db.from("agent_identifiers").insert({ agent_id: f.luca.agent.id, kind: "phone", hash: crypto.randomUUID(), hint: "+44 •••• 0123" });
  });
  afterAll(async () => {
    if (!f) return;
    await f.db.from("contacts").delete().eq("requester_agent", f.luca.agent.id);
    for (const key of ["tbrixton", "tnapoli"]) if (biz[key]) await f.db.from("business_prices").delete().eq("agent_id", biz[key].id);
    for (const id of users) { await f.db.from("agents").delete().eq("owner_id", id); await f.db.auth.admin.deleteUser(id); }
    await f.cleanup();
  });

  const say = async (text: string) => {
    const { handleOwnerMessage } = await import("@/lib/coordination/orchestrator");
    await handleOwnerMessage({ userId: f.luca.agent.owner_id, agent: f.luca.agent, conversationId: f.myAgent, text });
  };
  const last = async (conversationId = f.myAgent) => (await f.db.from("messages").select("content, metadata, thread_id, sender_user_id").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(1).single()).data!;
  const meta = (m: { metadata: unknown }) => m.metadata as { kind?: string; business?: { handle: string; name: string; area?: string }; href?: string };

  it("in the chat with a business, an order (no @) starts in My Agent, and the chat says where", async () => {
    const { orderFromBusinessChat } = await import("@/lib/ordering/order-entry");
    const buyer = f.luca.agent;
    expect(await orderFromBusinessChat({ userId: buyer.owner_id, buyer, businessChatId: f.direct, business: { handle: biz.sole.handle, type: "business" }, text: "I'd like a margherita at 13:30" })).toBe(true);
    const inChat = await last(f.direct);
    expect(meta(inChat)).toMatchObject({ kind: "order_started" });
    expect(inChat.content).toBe(`🛒 I've started your order with @${biz.sole.handle} in My Agent: you'll choose, approve and pay there.`);
    const thread = meta(inChat).href!.split("?t=")[1];
    expect(meta(inChat).href).toBe(`/chats/${f.myAgent}?t=${thread}`);
    // The My Agent topic: what they said, then the order card (who it's from, clearly).
    const { data: topic } = await f.db.from("messages").select("content, metadata, sender_user_id").eq("thread_id", thread).order("created_at");
    expect(topic!.map((m) => (m.sender_user_id ? `you: ${m.content}` : (m.metadata as { kind?: string }).kind))).toEqual(["you: I'd like a margherita at 13:30", "order_draft"]);
    expect((topic![1].metadata as { business: unknown }).business).toMatchObject({ handle: biz.sole.handle, name: "Trattoria Sole", area: "London SW1A" });
  });

  it("…and a question there still goes to the business's agent (no topic is left behind)", async () => {
    const { orderFromBusinessChat } = await import("@/lib/ordering/order-entry");
    const before = (await f.db.from("agent_threads").select("id").eq("owner_id", f.luca.agent.owner_id)).data!.length;
    expect(await orderFromBusinessChat({ userId: f.luca.agent.owner_id, buyer: f.luca.agent, businessChatId: f.direct, business: { handle: biz.sole.handle, type: "business" }, text: "What time do you open?" })).toBe(false);
    expect((await f.db.from("agent_threads").select("id").eq("owner_id", f.luca.agent.owner_id)).data!.length).toBe(before);
  });

  it("in My Agent, a name several businesses you know share: which one (answered by area)", async () => {
    await say("I'd like a margherita from Trattoria at 13:30");
    const m = await last();
    expect(meta(m).kind).toBe("order_which_business");
    expect(m.content).toBe(`Which Trattoria do you mean?\n- @${biz.tbrixton.handle} (Trattoria Brixton, London SW9)\n- @${biz.sole.handle} (Trattoria Sole, London SW1A)\nTell me which (its @handle, name or area).`);
    await say("the Brixton one");
    expect(meta(await last())).toMatchObject({ kind: "order_draft", business: { handle: biz.tbrixton.handle, name: "Trattoria Brixton", area: "London SW9" } });
  });

  it("a name only one business you know matches: that one", async () => {
    await say("I'd like a margherita from Trattoria Sole at 13:30");
    expect(meta(await last())).toMatchObject({ kind: "order_draft", business: { handle: biz.sole.handle } });
  });

  it("an order question waits in its own topic: a new request elsewhere isn't taken as its answer", async () => {
    const { handleOwnerMessage } = await import("@/lib/coordination/orchestrator");
    const { withThread } = await import("@/lib/agents/thread-context");
    const { resolveThread } = await import("@/lib/agents/threads");
    const sayIn = async (thread: string, text: string) => withThread({ conversationId: f.myAgent, threadId: thread }, () => handleOwnerMessage({ userId: f.luca.agent.owner_id, agent: f.luca.agent, conversationId: f.myAgent, text }));
    const first = await resolveThread({ userId: f.luca.agent.owner_id, conversationId: f.myAgent, text: "first" });
    // Too soon: "They need 20 minutes' notice… Shall I make it …?"
    const zone = (await f.db.from("business_ordering").select("timezone").eq("agent_id", biz.sole.id).single()).data!.timezone;
    const soon = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(Date.now() + 5 * 60_000));
    await sayIn(first, `I'd like a margherita from @${biz.sole.handle} at ${soon}`);
    expect((await f.db.from("messages").select("metadata").eq("thread_id", first).order("created_at", { ascending: false }).limit(1).single()).data!.metadata).toMatchObject({ kind: "order_ask" });
    // A new topic: "at 13:30" there is not the answer to the other topic's question.
    const second = await resolveThread({ userId: f.luca.agent.owner_id, conversationId: f.myAgent, text: "second" });
    await sayIn(second, "at 13:30");
    const { data: inSecond } = await f.db.from("messages").select("metadata").eq("thread_id", second).not("sender_agent_id", "is", null);
    expect(inSecond!.some((m) => (m.metadata as { kind?: string }).kind === "order_draft")).toBe(false);
    // In its own topic, it is.
    await sayIn(first, "at 13:30");
    expect((await f.db.from("messages").select("metadata").eq("thread_id", first).order("created_at", { ascending: false }).limit(1).single()).data!.metadata).toMatchObject({ kind: "order_draft" });
  });

  it("a business you don't know, by name: never an order; it says how to order by @handle", async () => {
    await say("I'd like a margherita from Trattoria Napoli at 13:30");
    const m = await last();
    expect(meta(m).kind).toBe("order_business_suggestions");
    expect(m.content).toBe(`I found this business on AGENTME:\n- @${biz.tnapoli.handle} (Trattoria Napoli, London W1D)\nTo order, mention the one you mean with its @handle, e.g. "I'd like a margherita from @${biz.tnapoli.handle} at 13:30".`);
  });
});
