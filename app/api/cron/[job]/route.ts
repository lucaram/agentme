import { timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { LEASE_SECONDS, maintainNow, sweepNow, withLease } from "@/lib/coordination/sweeper";

/**
 * Background jobs when deployed: Supabase's scheduler (pg_cron) calls POST /api/cron/sweep every minute
 * and /api/cron/maintain every 15 minutes, with "Authorization: Bearer <CRON_SECRET>" (see the migration
 * 20261205120000_scheduled_jobs and README "Background jobs"). Off until CRON_SECRET is set. One run of
 * each at a time, however many callers (the lease); every job is safe to run twice.
 */
export async function POST(request: Request, { params }: { params: Promise<{ job: string }> }) {
  const { job } = await params;
  if (job !== "sweep" && job !== "maintain") return Response.json({ error: "Not found" }, { status: 404 });
  const secret = env.cronSecret;
  if (secret.length < 32) return Response.json({ error: "Not configured" }, { status: 503 });
  if (!authorized(request.headers.get("authorization"), secret)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const run = job === "sweep" ? await withLease("sweep", LEASE_SECONDS.sweep, sweepNow) : await withLease("maintain", LEASE_SECONDS.maintain, maintainNow);
  return Response.json(run);
}

/** "Bearer <secret>", compared in constant time. */
function authorized(header: string | null, secret: string): boolean {
  const given = Buffer.from(header ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
