/**
 * Passkeys and AP2 cart mandates: a person sets up a passkey, approves exactly one cart with it, and
 * the approval is checked in full before it's relied on: once only, unchanged, theirs, not expired,
 * for this business and total. A software passkey stands in for the phone; isolated users.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";
import { planBusinessFixture } from "../fixtures/plan-business";
import { SoftAuthenticator } from "../helpers/soft-authenticator";

const auth = vi.hoisted(() => ({ agentId: "" }));
vi.mock("@/lib/auth", () => ({ requireAgent: async () => { const { getAgentById } = await import("@/lib/data/agents"); const agent = await getAgentById(auth.agentId); if (!agent) throw new Error("Not signed in"); return { agent, user: { id: agent.owner_id, businessRole: null } }; } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// Face ID for important changes has its own tests (face-id.test.ts): here it was just confirmed.
vi.mock("@/lib/signin/face-id", () => ({ needsFaceId: async () => null, firstFaceIdBlocked: async () => null }));

describe.skipIf(!dbUp)("passkeys and signed approvals (live)", () => {
  let f: Awaited<ReturnType<typeof planBusinessFixture>>;
  let phone: SoftAuthenticator;
  beforeAll(async () => {
    f = await planBusinessFixture();
    auth.agentId = f.luca.agent.id;
    const { relyingParty } = await import("@/lib/passkeys/webauthn");
    const { rpID, origin } = relyingParty();
    phone = new SoftAuthenticator(rpID, origin);
  });
  afterAll(async () => { await f?.cleanup(); });

  const lib = async () => ({ actions: await import("@/app/(app)/settings/passkeys/actions"), store: await import("@/lib/mandates/store"), cart: await import("@/lib/mandates/cart"), webauthn: await import("@/lib/passkeys/webauthn") });
  const cartFor = async (total: number) => {
    const { cart } = await lib();
    return cart.buildCartMandate({
      orderId: crypto.randomUUID(), merchant: { agent_id: f.business.agent.id, handle: f.business.agent.handle, name: "Trattoria" }, buyer: { agent_id: f.luca.agent.id },
      currency: "GBP", lines: [{ product_id: "gid://agentme/Product/p", variant_id: "gid://agentme/ProductVariant/v", title: "Margherita", quantity: 2, unit_amount: total / 2 }],
      fulfilment: { type: "pickup", at: new Date(Date.now() + 3_600_000).toISOString() }, shared: { name: "Luca" }, expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
  };

  it("sets up a passkey: the device's answer is checked and only the public key is kept", async () => {
    const { actions } = await lib();
    const options = await actions.passkeyOptionsAction();
    if ("error" in options) throw new Error(options.error);
    expect(options).toMatchObject({ rp: { name: "AGENTME" }, authenticatorSelection: { userVerification: "required" } });
    expect(await actions.savePasskeyAction(phone.register(options) as never, "Luca's phone")).toEqual({});
    const { data } = await f.db.from("passkeys").select("name, credential_id, public_key").eq("user_id", f.luca.agent.owner_id).single();
    expect(data).toMatchObject({ name: "Luca's phone", credential_id: phone.id });
    // The same answer can't be saved twice (its challenge is spent).
    expect(await actions.savePasskeyAction(phone.register(options) as never, "Again")).toEqual({ error: "That took too long. Please try again." });
  });

  it("approves one cart: signed, checked in full, used once", async () => {
    const { store } = await lib();
    const userId = f.luca.agent.owner_id;
    const created = await store.createMandate(userId, await cartFor(1700));
    if ("error" in created) throw new Error(created.error);
    // Not yet approved: nothing can rely on it.
    expect(await store.checkMandate(created.id, {})).toEqual({ ok: false, reason: "This hasn't been approved." });
    const options = await store.approvalOptions(userId, created.id);
    if ("error" in options) throw new Error(options.error);
    expect(await store.approveMandate(userId, created.id, phone.sign(options) as never)).toEqual({ ok: true });
    const expected = { merchantAgentId: f.business.agent.id, buyerAgentId: f.luca.agent.id, total: 1700, currency: "GBP" };
    expect(await store.checkMandate(created.id, expected)).toMatchObject({ ok: true, mandate: { total_amount: 1700, merchant: { handle: f.business.agent.handle } } });
    // About something else: refused.
    expect(await store.checkMandate(created.id, { ...expected, total: 1600 })).toEqual({ ok: false, reason: "The total doesn't match what was approved." });
    expect(await store.checkMandate(created.id, { ...expected, merchantAgentId: f.marco.agent.id })).toEqual({ ok: false, reason: "This approval is for a different business." });
    // Used once; a second use (a replay) is refused.
    expect(await store.spendMandate(created.id)).toBe(true);
    expect(await store.spendMandate(created.id)).toBe(false);
    expect(await store.checkMandate(created.id, expected)).toEqual({ ok: false, reason: "This approval was already used." });
  });

  it("refuses a changed cart, a signature from another site, someone else's passkey, and an expired approval", async () => {
    const { store } = await lib();
    const userId = f.luca.agent.owner_id;
    // Changed after signing: one penny more.
    const a = await store.createMandate(userId, await cartFor(1700));
    if ("error" in a) throw new Error(a.error);
    const optsA = await store.approvalOptions(userId, a.id);
    if ("error" in optsA) throw new Error(optsA.error);
    expect(await store.approveMandate(userId, a.id, phone.sign(optsA) as never)).toEqual({ ok: true });
    const { data: row } = await f.db.from("mandates").select("contents").eq("id", a.id).single();
    const tampered = row!.contents as { total_amount: number; line_items: { unit_amount: number }[] };
    tampered.total_amount = 1702; tampered.line_items[0].unit_amount = 851;
    await f.db.from("mandates").update({ contents: tampered as never }).eq("id", a.id);
    expect(await store.checkMandate(a.id, {})).toEqual({ ok: false, reason: "This approval was changed after it was signed." });
    // Signed on a look-alike site: refused when given.
    const b = await store.createMandate(userId, await cartFor(1000));
    if ("error" in b) throw new Error(b.error);
    const optsB = await store.approvalOptions(userId, b.id);
    if ("error" in optsB) throw new Error(optsB.error);
    expect(await store.approveMandate(userId, b.id, phone.sign(optsB, "https://agentme.evil.example") as never)).toEqual({ ok: false, reason: "The signature doesn't match." });
    // A passkey that isn't this person's.
    const { relyingParty } = await lib().then((l) => l.webauthn);
    const { rpID, origin } = relyingParty();
    const stranger = new SoftAuthenticator(rpID, origin);
    expect(await store.approveMandate(userId, b.id, stranger.sign(optsB) as never)).toEqual({ ok: false, reason: "That passkey isn't one of yours." });
    // Someone else can't approve (or even prompt for) this person's mandate.
    expect(await store.approvalOptions(f.marco.agent.owner_id, b.id)).toEqual({ error: "Not found." });
    // Expired.
    await f.db.from("mandates").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", b.id);
    expect(await store.approveMandate(userId, b.id, phone.sign(optsB) as never)).toEqual({ ok: false, reason: "This approval has expired. Please start again." });
  });

  it("'Try it' in Settings: a £0.00 test approval signed, checked and used", async () => {
    const { actions } = await lib();
    const prepared = await actions.testApprovalOptionsAction();
    if ("error" in prepared) throw new Error(prepared.error);
    expect(await actions.testApprovalAction(prepared.mandateId, phone.sign(prepared.options) as never)).toEqual({});
    expect((await f.db.from("mandates").select("status").eq("id", prepared.mandateId).single()).data!.status).toBe("used");
    expect((await f.db.from("passkeys").select("last_used_at").eq("user_id", f.luca.agent.owner_id).single()).data!.last_used_at).not.toBeNull();
  });
});
