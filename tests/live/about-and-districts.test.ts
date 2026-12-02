/**
 * About, polished: "Improve this for me" drafts a description from what the business told its agent
 * (nothing saved until it's used); the address's postcode is tidied, and a missing one is pointed out;
 * "Suggest districts near you" finds delivery districts around the business (a local stand-in for
 * postcodes.io here). Isolated business, deleted afterwards.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id, businessRole: "owner" } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), after: vi.fn() }));

describe.skipIf(!dbUp)("About, polished (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let server: Server;
  const asked: string[] = [];
  const base = process.env.POSTCODES_API_BASE;
  beforeAll(async () => {
    server = createServer((req, res) => {
      asked.push(req.url ?? "");
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/outcodes/SW1A/nearest")) return res.end(JSON.stringify({ status: 200, result: [{ outcode: "SW1A" }, { outcode: "SW1E" }, { outcode: "SW1H" }, { outcode: "WC2N" }] }));
      res.statusCode = 404;
      res.end(JSON.stringify({ status: 404, error: "Outcode not found" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.POSTCODES_API_BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    f = await planBusinessFixture();
    auth.agentId = f.business.agent.id;
    const row = { agent_id: f.business.agent.id, kind: "product", description: null, tags: [] as string[], price_type: "fixed", currency: "GBP", duration_minutes: null, needs_booking: false, source_url: null, source_label: null, visibility: "public", found_price: null, found_item: null, corrected: true, added: true, hidden: false, read_at: null, variant: null };
    await f.db.from("business_prices").insert([{ ...row, group_id: crypto.randomUUID(), category: "Pizza", item: "Margherita", price: 8.5 }, { ...row, group_id: crypto.randomUUID(), category: "Pasta", item: "Carbonara", price: 11 }]);
  });
  afterAll(async () => {
    if (base === undefined) delete process.env.POSTCODES_API_BASE; else process.env.POSTCODES_API_BASE = base;
    await new Promise((resolve) => server.close(resolve));
    await f?.cleanup();
  });
  const actions = () => import("@/app/(app)/business/actions");
  const info = async () => (await f.db.from("agents").select("business_info").eq("id", f.business.agent.id).single()).data!.business_info as Record<string, unknown>;
  const form = (fields: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.set(k, v); return fd; };

  it("'Improve this for me' drafts from what the business told its agent, and saves nothing", async () => {
    const before = await info();
    const r = await (await actions()).improveAboutAction("pizza and pasta");
    expect(r.about).toContain("Trattoria Sole");
    expect(r.about).toMatch(/pizza/); expect(r.about).toMatch(/pasta/);
    expect(await info()).toEqual(before);
  });

  it("the address's postcode is tidied; a missing one is pointed out", async () => {
    const { saveBusinessInfoAction } = await actions();
    const noPostcode = await saveBusinessInfoAction(undefined, form({ about: "Family-run Italian.", address: "12 High Street, Camden", address_was: "" }));
    expect(noPostcode).toMatchObject({ saved: true, notice: expect.stringMatching(/^Add your postcode/) });
    const tidied = await saveBusinessInfoAction(undefined, form({ about: "Family-run Italian.", address: "1 Parliament Street, London sw1a2aa", address_was: "" }));
    expect(tidied).toEqual({ saved: true, addedLinks: 0 });
    expect((await info()).address).toBe("1 Parliament Street, London SW1A 2AA");
  });

  it("'Suggest districts near you' finds the districts around the business (only its own district is sent)", async () => {
    const { suggestDistrictsAction } = await import("@/app/(app)/business/ordering-actions");
    asked.length = 0;
    expect(await suggestDistrictsAction()).toEqual({ districts: ["SW1A", "SW1E", "SW1H", "WC2N"] });
    expect(asked).toEqual(["/outcodes/SW1A/nearest?limit=12&radius=2000"]);
    // No postcode in the address: say so.
    await f.db.from("agents").update({ business_info: { ...(await info()), address: "12 High Street, Camden" } }).eq("id", f.business.agent.id);
    expect(await suggestDistrictsAction()).toEqual({ error: "Add your address with its postcode in About first." });
  });
});
