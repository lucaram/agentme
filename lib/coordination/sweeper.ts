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
import { expireUnaccepted, expireUnconfirmedTimes, removeOldDeliveryDetails, retryRefunds, warnLateOrders } from "@/lib/orders/lifecycle";

const SWEEP_EVERY_MS = 30_000;
const PRUNE_EVERY_MS = 15 * 60_000;

declare global {
  var __agentmeSweeper: ReturnType<typeof setInterval> | undefined;
}

/**
 * Background maintenance for a long-running Node server (`next dev` / `next start`):
 * resumes coordination tasks whose worker died, and prunes old rate-limit windows
 * unfinished contact lists, and re-reads business links older than a day.
 * Safe with several instances: task claims are atomic in Postgres.
 * (On serverless hosting, call the same functions from a scheduled cron route instead.)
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

export function startSweeper() {
  if (globalThis.__agentmeSweeper) return;
  let lastPrune = 0;
  let running = false;
  let maintaining = false;
  /**
   * Housekeeping, on its own: it reads other people's websites, which can be slow, and must never hold up
   * the recovery of interrupted plans. Each job is separate too: one that fails doesn't stop the rest.
   */
  const maintain = async () => {
    if (maintaining) return;
    maintaining = true;
    try {
      for (const [name, job] of MAINTENANCE) {
        try {
          await job();
        } catch (error) {
          console.error(`[agentme] maintenance (${name}) failed`, error instanceof Error ? error.message : error);
        }
      }
    } finally {
      maintaining = false;
    }
  };
  const tick = async () => {
    if (Date.now() - lastPrune > PRUNE_EVERY_MS) {
      lastPrune = Date.now();
      void maintain();
    }
    if (running) return;
    running = true;
    try {
      const resumed = await recoverStuckTasks();
      if (resumed) console.log(`[agentme] resumed ${resumed} interrupted task(s)`);
      // Paid orders the business didn't accept within 15 minutes: refunded (checked every tick, so on time).
      const expired = await expireUnaccepted().catch(() => 0);
      if (expired) console.log(`[agentme] refunded ${expired} order(s) the business didn't answer`);
      // A later time the customer didn't OK within 15 minutes: refunded too.
      const unconfirmed = await expireUnconfirmedTimes().catch(() => 0);
      if (unconfirmed) console.log(`[agentme] refunded ${unconfirmed} order(s) whose new time wasn't confirmed`);
      // Courier jobs not answered in 10 minutes: the business is told at once.
      const missedJobs = await expireUnansweredJobs().catch(() => 0);
      if (missedJobs) console.log(`[agentme] ${missedJobs} courier job(s) not answered in time`);
      // Orders running late: the business is reminded, the customer told (once each).
      const late = await warnLateOrders().catch(() => 0);
      if (late) console.log(`[agentme] sent ${late} late-order warning(s)`);
    } catch (error) {
      console.error("[agentme] sweeper error", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  globalThis.__agentmeSweeper = setInterval(tick, SWEEP_EVERY_MS);
  // Run soon after boot so tasks interrupted by a restart resume quickly.
  setTimeout(tick, 5_000);
}
