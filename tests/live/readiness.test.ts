/**
 * Where a business's own sources disagree, and the one-tap answers: its published website shows other
 * opening hours or another address than the ones it set; its pickup times fall when it's closed. "Use the
 * website's …" / "Use your opening hours for pickup" fix it; "Keep mine" / "That's right" hide it until
 * either side changes. Isolated business, deleted afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id, businessRole: "owner" } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const W = [["12:00", "15:00"], ["18:00", "23:00"]] as [string, string][];
const TUE_SUN = { tue: W, wed: W, thu: W, fri: W, sat: W, sun: W };

describe.skipIf(!dbUp)("where a business's sources disagree (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  beforeAll(async () => {
    f = await planBusinessFixture();
    auth.agentId = f.business.agent.id;
    const biz = f.business.agent.id;
    await f.db.from("agents").update({ business_info: { ...(f.business.agent.business_info as object), opening_hours: TUE_SUN, hours: "Tue–Sun 12:00–15:00 and 18:00–23:00. Closed Monday.", address: "12 High Street, London SW1A 1AA" } }).eq("id", biz);
    // The published website says otherwise.
    const { error } = await f.db.from("business_sites").insert({ agent_id: biz, url: "https://sole.example/", domain: "sole.example", status: "ready", live_at: new Date().toISOString(),
      learned: { summary: "", hours: "Mon–Sun 12:00–22:00", address: "4 New Road, London NW1 2AB", phone: "", email: "", facts: [], faqs: [] } });
    if (error) throw error;
    // Pickup set to different times, including Monday (closed).
    await f.db.from("business_ordering").upsert({ agent_id: biz, enabled: true, pickup_same_as_opening: false, hours: { mon: [["12:00", "21:00"]], tue: [["12:00", "15:00"]] } });
  });
  afterAll(async () => { await f?.db.from("business_sites").delete().eq("agent_id", f.business.agent.id); await f?.cleanup(); });

  const conflicts = async () => (await import("@/lib/business/readiness-server")).conflictsFor(f.business.agent.id);
  const resolve = async (key: string, choice: "fix" | "keep") => (await import("@/app/(app)/business/readiness-actions")).resolveConflictAction(key, choice);
  const info = async () => (await f.db.from("agents").select("business_info").eq("id", f.business.agent.id).single()).data!.business_info as Record<string, unknown>;

  it("finds each disagreement", async () => {
    expect((await conflicts()).map((c) => [c.kind, c.other])).toEqual([
      ["hours_website", "Mon–Sun 12:00–22:00"],
      ["address_website", "4 New Road, London NW1 2AB"],
      ["pickup_closed", "Pickup on Monday (12:00–21:00), when you're closed"],
    ]);
  });

  it("'Use the website's hours' sets them day by day (and in words)", async () => {
    const hours = (await conflicts()).find((c) => c.kind === "hours_website")!;
    expect(await resolve(hours.key, "fix")).toEqual({ done: "Updated." });
    const every = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["12:00", "22:00"]]]));
    expect(await info()).toMatchObject({ opening_hours: every, hours: "Every day 12:00–22:00." });
    expect((await conflicts()).map((c) => c.kind)).toEqual(["address_website"]); // Monday is open now, so pickup is fine too
    // Acting on it again: already sorted.
    expect(await resolve(hours.key, "fix")).toEqual({ error: "This was already sorted." });
  });

  it("'Keep mine' hides it until either side changes", async () => {
    const address = (await conflicts()).find((c) => c.kind === "address_website")!;
    expect(await resolve(address.key, "keep")).toEqual({ done: "Kept as it is." });
    expect(await conflicts()).toEqual([]);
    expect((await info()).address).toBe("12 High Street, London SW1A 1AA");
    await f.db.from("business_sites").update({ learned: { summary: "", hours: "Mon–Sun 12:00–22:00", address: "9 Other Lane, London E1 6AN", phone: "", email: "", facts: [], faqs: [] } }).eq("agent_id", f.business.agent.id);
    expect((await conflicts()).map((c) => c.kind)).toEqual(["address_website"]);
  });

  it("'Use your opening hours for pickup'", async () => {
    await f.db.from("agents").update({ business_info: { ...(await info()), opening_hours: TUE_SUN, dismissed_conflicts: [] } }).eq("id", f.business.agent.id);
    const pickup = (await conflicts()).find((c) => c.kind === "pickup_closed")!;
    expect(await resolve(pickup.key, "fix")).toEqual({ done: "Updated." });
    expect((await f.db.from("business_ordering").select("pickup_same_as_opening").eq("agent_id", f.business.agent.id).single()).data).toEqual({ pickup_same_as_opening: true });
    expect((await conflicts()).some((c) => c.kind === "pickup_closed")).toBe(false);
  });
});
