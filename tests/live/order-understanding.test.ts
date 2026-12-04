/**
 * Your agent understands what you ask for, the way a good waiter would: a broad word ("chicken") or a
 * partial name ("tandoori chicken") is a question listing what it could be; your answer narrows it; a
 * dish the business lists but doesn't take orders for is said so (never "not on the menu"); only what
 * it truly doesn't sell (a t-shirt) is "doesn't sell". The test model reads the order; the safety net in
 * code is what's tested here. Isolated users, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/a2a/client", () => ({ sendAgentMessage: vi.fn(async () => ({ ok: true, text: "Yes.", data: null, state: "completed", taskId: crypto.randomUUID() })) }));

const middayZone = () => {
  for (let offset = -12; offset <= 14; offset++) {
    const zone = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(new Date())) === 12) return zone;
  }
  throw new Error("no midday zone");
};

describe.skipIf(!dbUp)("understanding what you order (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  beforeAll(async () => {
    f = await planBusinessFixture();
    const biz = f.business.agent.id;
    const row = (item: string, category: string, price: number, orderable: boolean, description: string | null = null) => ({ agent_id: biz, group_id: crypto.randomUUID(), kind: "product", category, item, variant: null, description, tags: [] as string[], price_type: "fixed", price, currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null, orderable });
    const { error } = await f.db.from("business_prices").insert([
      row("Tandoori Chicken", "From the Tandoori", 9.5, false, "Chicken on the bone marinated in yoghurt."),
      row("Tandoori Lamb Chops", "From the Tandoori", 9.25, false),
      row("Tandoori Chicken Methi Masala (On the bone)", "Chef's Special Curries", 15.5, true, "Grilled tandoori chicken with green chillies and methi leaves."),
      row("Old Delhi Butter Chicken", "Chef's Special Curries", 13, true, "Murgh makhani, tandoori chicken breasts in a tomato sauce."),
      row("Chicken Briyani", "Briyani", 11.95, true),
      row("Butter Naan", "Breads", 3.25, true),
      row("Garlic Naan", "Breads", 3.5, true),
    ]);
    if (error) throw error;
    const allWeek = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["10:00", "23:00"]]]));
    await f.db.from("agents").update({ business_info: { ...(f.business.agent.business_info as object), opening_hours: allWeek } }).eq("id", biz);
    // Only the items chosen can be ordered (Tandoori Chicken and the lamb chops weren't).
    await f.db.from("business_ordering").upsert({ agent_id: biz, enabled: true, timezone: middayZone(), notice_minutes: 20, menu: "some" });
    await f.db.from("business_stripe").upsert({ agent_id: biz, stripe_account_id: `acct_test${Math.random().toString(36).slice(2, 10)}`, charges_enabled: true, details_submitted: true });
    await f.db.from("agent_identifiers").insert({ agent_id: f.luca.agent.id, kind: "phone", hash: crypto.randomUUID(), hint: "+44 •••• 0123" });
  });
  afterAll(async () => { await f?.cleanup(); });

  const at = () => `@${f.business.agent.handle}`;
  const say = async (text: string) => {
    const { handleOwnerMessage } = await import("@/lib/coordination/orchestrator");
    await handleOwnerMessage({ userId: f.luca.agent.owner_id, agent: f.luca.agent, conversationId: f.myAgent, text });
  };
  const last = async () => (await f.db.from("messages").select("content, metadata").eq("conversation_id", f.myAgent).not("sender_agent_id", "is", null).order("created_at", { ascending: false }).limit(1).single()).data!;
  const meta = (m: { metadata: unknown }) => m.metadata as { kind?: string; lines?: { title: string; quantity: number }[] };

  it("'chicken': a question listing every chicken dish that can be ordered; the answer picks one", async () => {
    await say(`I want to order chicken from ${at()} at 13:30`);
    const m = await last();
    expect(meta(m).kind).toBe("order_ask");
    expect(m.content).toMatch(new RegExp(`^Which chicken would you like\\? ${at()} has:\\n`));
    for (const dish of ["Tandoori Chicken Methi Masala (On the bone) · £15.50", "Old Delhi Butter Chicken · £13.00", "Chicken Briyani · £11.95"]) expect(m.content).toContain(`- ${dish}`);
    await say("the methi masala");
    const card = await last();
    expect(meta(card)).toMatchObject({ kind: "order_draft", lines: [{ title: "Tandoori Chicken Methi Masala (On the bone)", quantity: 1 }] });
  });

  it("'tandoori chicken': the exact dish can't be ordered, so it says so and offers what can", async () => {
    await say(`I want to order tandoori chicken from ${at()} at 13:30`);
    const m = await last();
    expect(m.content).toMatch(/^Tandoori Chicken itself can't be ordered through AGENTME\. Which tandoori chicken would you like\? @\S+ has:\n/);
    expect(m.content).toContain("- Tandoori Chicken Methi Masala (On the bone) · £15.50");
  });

  it("answering the question: 'garlic' after 'Which naans?' is the Garlic Naan, with the 2 asked for", async () => {
    await say(`I want to order 2 naans from ${at()} at 13:30`);
    expect(meta(await last()).kind).toBe("order_ask");
    await say("garlic");
    expect(meta(await last())).toMatchObject({ kind: "order_draft", lines: [{ title: "Garlic Naan", quantity: 2 }] });
  });

  it("'2 naans': both naans are offered; '2 garlic naans' is the item", async () => {
    await say(`I want to order 2 naans from ${at()} at 13:30`);
    expect((await last()).content).toMatch(/^Which naans would you like\? @\S+ has:\n- Butter Naan · £3\.25\n- Garlic Naan · £3\.50/);
    await say(`I want to order 2 garlic naans from ${at()} at 13:30`);
    expect(meta(await last())).toMatchObject({ kind: "order_draft", lines: [{ title: "Garlic Naan", quantity: 2 }] });
  });

  it("only on the business's list (not orderable): said so, never 'not on the menu'", async () => {
    await say(`I want to order lamb chops from ${at()} at 13:30`);
    expect((await last()).content).toBe(`Tandoori Lamb Chops is on ${at()}'s menu, but can't be ordered through AGENTME. You could contact them directly. What else would you like?`);
  });

  it("what the business truly doesn't sell", async () => {
    await say(`I want to order a t-shirt from ${at()} at 13:30`);
    expect((await last()).content).toBe(`${at()} doesn't have anything like "t-shirt" on its menu. What would you like instead?`);
  });
});
