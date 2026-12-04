/**
 * Background jobs when deployed: the scheduler's routes (/api/cron/sweep, /api/cron/maintain) run only
 * with the secret, and one run of each job happens at a time (a lease in the database). The work itself
 * is stubbed here (it's tested on its own); the leases are real, under names of their own.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbUp } from "./env";

const ran = vi.hoisted(() => ({ sweep: 0, maintain: 0 }));
vi.mock("@/lib/coordination/sweeper", async (original) => {
  const real = await original<typeof import("@/lib/coordination/sweeper")>();
  return {
    ...real,
    sweepNow: async () => { ran.sweep++; return { "unaccepted orders refunded": 0 }; },
    maintainNow: async () => { ran.maintain++; return []; },
    // The real lease, but never the names a running dev server's timer uses.
    withLease: (name: "sweep" | "maintain", seconds: number, run: () => Promise<unknown>) => real.withLease(`test-${name}-${process.pid}` as "sweep", seconds, run),
  };
});

const SECRET = "test-cron-secret-0123456789-abcdefghij";

describe.skipIf(!dbUp)("scheduled background jobs (live)", () => {
  const saved = process.env.CRON_SECRET;
  beforeAll(() => { process.env.CRON_SECRET = SECRET; });
  afterAll(() => { if (saved === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = saved; });

  const call = async (job: string, auth?: string) => {
    const { POST } = await import("@/app/api/cron/[job]/route");
    const res = await POST(new Request(`http://localhost/api/cron/${job}`, { method: "POST", headers: auth ? { authorization: auth } : {} }), { params: Promise.resolve({ job }) });
    return { status: res.status, body: await res.json() };
  };

  it("only with the secret; only the two jobs", async () => {
    expect(await call("sweep")).toEqual({ status: 401, body: { error: "Unauthorized" } });
    expect(await call("sweep", `Bearer ${SECRET}x`)).toEqual({ status: 401, body: { error: "Unauthorized" } });
    expect(await call("sweep", SECRET)).toEqual({ status: 401, body: { error: "Unauthorized" } });
    expect(await call("delete-everything", `Bearer ${SECRET}`)).toEqual({ status: 404, body: { error: "Not found" } });
    expect(ran).toEqual({ sweep: 0, maintain: 0 });
    expect(await call("sweep", `Bearer ${SECRET}`)).toEqual({ status: 200, body: { ran: true, result: { "unaccepted orders refunded": 0 } } });
    expect(await call("maintain", `Bearer ${SECRET}`)).toEqual({ status: 200, body: { ran: true, result: [] } });
    expect(ran).toEqual({ sweep: 1, maintain: 1 });
  });

  it("off until a secret (32+ characters) is set", async () => {
    process.env.CRON_SECRET = "short";
    expect(await call("sweep", "Bearer short")).toEqual({ status: 503, body: { error: "Not configured" } });
    delete process.env.CRON_SECRET;
    expect(await call("sweep", "Bearer ")).toEqual({ status: 503, body: { error: "Not configured" } });
    process.env.CRON_SECRET = SECRET;
  });

  it("one run at a time: a second caller waits its turn; a lease given back (or run out) is free again", async () => {
    const { adminClient } = await import("@/lib/supabase/admin");
    const db = adminClient();
    const name = `test-lease-${crypto.randomUUID()}`;
    const claim = async (holder: string, seconds = 60) => (await db.rpc("claim_sweeper_lease", { p_name: name, p_holder: holder, p_seconds: seconds })).data;
    expect(await claim("a")).toBe(true);
    expect(await claim("b")).toBe(false);
    expect(await claim("a")).toBe(true); // the holder can renew
    await db.rpc("release_sweeper_lease", { p_name: name, p_holder: "b" }); // not b's to give back
    expect(await claim("b")).toBe(false);
    await db.rpc("release_sweeper_lease", { p_name: name, p_holder: "a" });
    expect(await claim("b", 0)).toBe(true);
    expect(await claim("c")).toBe(true); // b's ran out at once
    // While one run holds the lease, another doesn't run at all.
    const { withLease } = await vi.importActual<typeof import("@/lib/coordination/sweeper")>("@/lib/coordination/sweeper");
    const lease = `test-overlap-${crypto.randomUUID()}` as "sweep";
    let inner: unknown;
    const outer = await withLease(lease, 60, async () => { inner = await withLease(lease, 60, async () => "second"); return "first"; });
    expect([outer, inner]).toEqual([{ ran: true, result: "first" }, { ran: false }]);
    await db.from("sweeper_leases").delete().like("name", "test-%");
  });

  it("the scheduler's call does nothing until Vault has the app's address and the secret (as locally)", async () => {
    const { adminClient } = await import("@/lib/supabase/admin");
    const { data, error } = await (adminClient().rpc as unknown as (fn: string, args: object) => Promise<{ data: unknown; error: unknown }>)("call_agentme_cron", { p_job: "sweep" });
    expect(error).toBeNull();
    expect(data).toBeNull();
  });
});
