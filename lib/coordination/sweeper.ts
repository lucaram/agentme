import { pruneAvatarFiles } from "@/lib/profile/avatar-server";
import "server-only";
import { recoverStuckTasks } from "@/lib/plans/engine";
import { pruneRateLimits } from "@/lib/limits";
import { pruneContactLists } from "@/lib/people/imports";
import { refreshDueSources } from "@/lib/business/sources";
import { nudgeBusinessGaps, refreshDueSites } from "@/lib/business/website";
import { autoResolveAppeals } from "@/lib/social/appeals";
import { pruneResearchCache } from "@/lib/research";
import { pruneAnswerLog } from "@/lib/business/answer-log";
import { pruneChatAttachments } from "@/lib/chat/files";
import { nudgeInactiveModerators, sendDigests } from "@/lib/social/digest";
import { expireGroupInvites } from "@/lib/social/groups";
import { expireUnansweredJobs } from "@/lib/orders/jobs";
import { adminClient } from "@/lib/supabase/admin";
import { expireUnaccepted, expireUnconfirmedTimes, remindUnaccepted, removeOldDeliveryDetails, retryRefunds, warnLateOrders } from "@/lib/orders/lifecycle";

const SWEEP_EVERY_MS = 30_000;
const PRUNE_EVERY_MS = 15 * 60_000;

declare global {
  var __agentmeSweeper: ReturnType<typeof setInterval> | undefined;
}

/**
 * Background maintenance for a long-running Node server (`next dev` / `next start`):
 * resumes coordination tasks whose worker died, and prunes old rate-limit windows
 * unfinished contact lists, and re-reads business links older than a day.
 * Safe with several instances: task claims are atomic in Postgres, and each run holds a lease.
 * When deployed, Supabase's scheduler calls the same work through /api/cron/sweep and /api/cron/maintain.
 */
const MAINTENANCE: readonly (readonly [string, () => Promise<unknown>])[] = [
  ["rate limits", pruneRateLimits],
  ["group invitations", expireGroupInvites],
  ["contact lists", pruneContactLists],
  ["business links", () => refreshDueSources()],
  // Business websites: the daily re-read (tells the owner what changed), and the weekly "customers asked about…".
  ["business websites", () => refreshDueSites()],
  ["business gaps", nudgeBusinessGaps],
  ["research cache", pruneResearchCache],
  ["answer log", pruneAnswerLog],
  ["chat attachments", pruneChatAttachments],
  ["profile avatars", pruneAvatarFiles],
  // Communities: appeals nobody answered in 3 days, the daily digest, quiet moderators.
  ["appeals", () => autoResolveAppeals()],
  ["digests", () => sendDigests()],
  ["quiet moderators", () => nudgeInactiveModerators()],
  // Orders: refunds that didn't go through the first time.
  ["order refunds", () => retryRefunds()],
  ["delivery details after 90 days", () => removeOldDeliveryDetails()],
];

/**
 * The every-minute work: interrupted plans resumed; paid orders a business didn't accept, and later
 * times a customer didn't OK, refunded; courier jobs not answered; late orders. Each step separate:
 * one that fails doesn't stop the rest. What each did (-1: failed).
 */
export async function sweepNow(): Promise<Record<string, number>> {
  const steps: [string, () => Promise<number>][] = [
    ["interrupted plans resumed", recoverStuckTasks],
    ["accept reminders (5 minutes left)", () => remindUnaccepted()],
    ["unaccepted orders refunded", expireUnaccepted],
    ["unconfirmed new times refunded", expireUnconfirmedTimes],
    ["courier jobs not answered", () => expireUnansweredJobs()],
    ["late-order warnings", () => warnLateOrders()],
  ];
  const done: Record<string, number> = {};
  for (const [name, step] of steps) {
    try {
      done[name] = Number(await step()) || 0;
      if (done[name]) console.log(`[agentme] ${name}: ${done[name]}`);
    } catch (error) {
      done[name] = -1;
      console.error(`[agentme] ${name} failed`, error instanceof Error ? error.message : error);
    }
  }
  return done;
}

/** The housekeeping (every 15 minutes): the jobs that failed, by name. */
export async function maintainNow(): Promise<string[]> {
  const failed: string[] = [];
  for (const [name, job] of MAINTENANCE) {
    try {
      await job();
    } catch (error) {
      failed.push(name);
      console.error(`[agentme] maintenance (${name}) failed`, error instanceof Error ? error.message : error);
    }
  }
  return failed;
}

/**
 * One run of a job at a time, whoever starts it (the scheduler, a dev server's timer, another server):
 * a lease in the database, given back when the run ends. If the lease can't be checked, it runs anyway
 * (every job is safe to run twice; missing a refund is worse).
 */
export async function withLease<T>(name: "sweep" | "maintain", seconds: number, run: () => Promise<T>): Promise<{ ran: true; result: T } | { ran: false }> {
  const holder = crypto.randomUUID();
  const db = adminClient();
  const { data: taken, error } = await db.rpc("claim_sweeper_lease", { p_name: name, p_holder: holder, p_seconds: seconds });
  if (error) console.error(`[agentme] couldn't check the ${name} lease: running anyway`, error.message);
  else if (!taken) return { ran: false };
  try {
    return { ran: true, result: await run() };
  } finally {
    if (!error) await db.rpc("release_sweeper_lease", { p_name: name, p_holder: holder });
  }
}

/** How long a run may hold its lease. */
export const LEASE_SECONDS = { sweep: 55, maintain: 14 * 60 } as const;

export function startSweeper() {
  if (globalThis.__agentmeSweeper) return;
  let lastPrune = 0;
  /**
   * Housekeeping on its own (it reads other people's websites, which can be slow, and must never hold up
   * the every-minute work). Both under the same leases as the scheduler's calls, so they never overlap.
   */
  const tick = () => {
    if (Date.now() - lastPrune > PRUNE_EVERY_MS) {
      lastPrune = Date.now();
      void withLease("maintain", LEASE_SECONDS.maintain, maintainNow).catch(() => undefined);
    }
    void withLease("sweep", LEASE_SECONDS.sweep, sweepNow).catch((error) => console.error("[agentme] sweeper error", error instanceof Error ? error.message : error));
  };
  globalThis.__agentmeSweeper = setInterval(tick, SWEEP_EVERY_MS);
  // Run soon after boot so tasks interrupted by a restart resume quickly.
  setTimeout(tick, 5_000);
}
