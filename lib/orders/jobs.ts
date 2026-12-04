import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { asJson } from "@/lib/data/json";
import { getOrCreateMyAgentConversation, postMessage } from "@/lib/data/chat";
import { notify } from "@/lib/social/shared";
import { orderingOf } from "@/lib/ordering/store";
import { canPartner } from "@/lib/ordering/partners";
import { timesLabel, whenOf } from "@/lib/ordering/eta";
import { addressLine } from "@/lib/ordering/delivery";
import { announce, businessThread, topicLink } from "./notify";
import { getOrder, markCollected, markReady, type Job, type OrderRow } from "./lifecycle";

/**
 * Courier partners on AGENTME. When a business with a courier partner accepts a delivery, the courier
 * gets a job in its own My Agent: accept or decline within 10 minutes (it sees the pickup, the area and
 * the time; the customer's address and phone only once it accepts), then picked up and delivered. Each
 * step updates the customer, as if the business had done it. Declined or not answered: the business is
 * told at once, and delivers it itself or books another courier.
 */
export const ANSWER_JOB_WITHIN_MS = 10 * 60_000;

type Partner = { id: string; owner_id: string; display_name: string; handle: string };

async function partnerOf(id: string): Promise<Partner | null> {
  const { data } = await adminClient().from("agents").select("id, owner_id, display_name, handle").eq("id", id).maybeSingle();
  return data;
}

/** The courier's topic for this job moves on (its state is its status line and list). */
async function jobState(orderId: string, partnerOwnerId: string, state: string) {
  await adminClient().from("agent_threads").update({ order_state: state, last_activity_at: new Date().toISOString() }).eq("order_id", orderId).eq("owner_id", partnerOwnerId);
}

/** The courier's job topic, for its notification and notes. */
async function jobTopic(orderId: string, partnerOwnerId: string) {
  const { data } = await adminClient().from("agent_threads").select("id, conversation_id").eq("order_id", orderId).eq("owner_id", partnerOwnerId).maybeSingle();
  return data;
}

/** A note in the business's topic for the order (and, if it needs them, a notification that opens it). */
async function tellBusiness(o: OrderRow, text: string, urgent = false) {
  const { data: business } = await adminClient().from("agents").select("id, owner_id").eq("id", o.business_agent_id).single();
  if (!business) return;
  const topic = await businessThread(o.id, business.owner_id);
  if (!topic) return;
  await postMessage({ conversationId: topic.conversation_id, threadId: topic.id, from: "agent", agentId: business.id, content: text, metadata: { kind: "order_update", order_id: o.id, event: "job" } });
  if (urgent) await notify([business.owner_id], "business", text, topicLink(topic), { kind: "order" });
}

/** Set the job's status, only if it's still `from` (so two answers can't both count). The order as it is then. */
async function moveJob(o: OrderRow, from: Job["status"], patch: Partial<Job>, more: Record<string, unknown> = {}): Promise<OrderRow | null> {
  const job = o.fulfilment.job!;
  const { data } = await adminClient().from("orders").update({ fulfilment: asJson({ ...o.fulfilment, ...more, job: { ...job, ...patch } }), updated_at: new Date().toISOString() })
    .eq("id", o.id).eq("fulfilment->job->>status", from).select("*").maybeSingle();
  return data as unknown as OrderRow | null;
}

/** A delivery the business just accepted: its courier partner (if it has one) is offered the job. Never fails the acceptance. */
export async function offerJob(o: OrderRow): Promise<void> {
  try {
    if (o.fulfilment.type !== "delivery" || o.fulfilment.job || o.fulfilment.courier || o.status !== "accepted") return;
    const settings = await orderingOf(o.business_agent_id);
    if (!settings.courier_partner_id || !(await canPartner(o.business_agent_id, settings.courier_partner_id))) return;
    const db = adminClient();
    const [partner, { data: business }] = await Promise.all([partnerOf(settings.courier_partner_id), db.from("agents").select("display_name, handle, business_info").eq("id", o.business_agent_id).single()]);
    if (!partner || !business) return;
    const now = Date.now();
    const job: Job = { partner_id: partner.id, status: "offered", offered_at: new Date(now).toISOString(), answer_by: new Date(now + ANSWER_JOB_WITHIN_MS).toISOString() };
    const { data: saved } = await db.from("orders").update({ fulfilment: asJson({ ...o.fulfilment, job }), updated_at: new Date(now).toISOString() }).eq("id", o.id).eq("status", "accepted").select("id").maybeSingle();
    if (!saved) return;
    const when = whenOf(o.fulfilment);
    const due = when ? timesLabel(when, settings.timezone, new Date(now)) : "";
    const pickup = (business.business_info as { address?: string } | null)?.address;
    const conversation = await getOrCreateMyAgentConversation(partner.owner_id);
    const { data: topic } = await db.from("agent_threads").insert({
      owner_id: partner.owner_id, conversation_id: conversation.id, order_id: o.id, order_state: "job_offered",
      title: `Delivery for ${business.display_name}${o.fulfilment.district ? ` → ${o.fulfilment.district}` : ""}${due ? ` · ${due}` : ""}`.slice(0, 80),
    }).select("id, conversation_id").single();
    if (!topic) throw new Error("couldn't open the courier's job topic");
    const text = `🛵 New delivery job from @${business.handle}: pick up at ${business.display_name}${pickup ? ` (${pickup})` : ""}, deliver${o.fulfilment.district ? ` to ${o.fulfilment.district}` : ""}${due ? ` ${due}` : ""}. Accept within 10 minutes.`;
    await postMessage({ conversationId: conversation.id, threadId: topic.id, from: "agent", agentId: partner.id, content: text, metadata: { kind: "delivery_job", order_id: o.id } });
    await notify([partner.owner_id], "business", text, topicLink(topic), { kind: "order", needsAction: true });
    await tellBusiness(o, `🛵 I've asked your courier partner ${partner.display_name} to deliver it. They have 10 minutes to accept.`);
  } catch (error) {
    console.error("courier job offer failed", o.id, error instanceof Error ? error.message : error);
  }
}

/** The courier's job, for its own steps: only the partner it was offered to. */
async function byPartner(orderId: string, partnerAgentId: string, act: (o: OrderRow, job: Job, partner: Partner) => Promise<{ error?: string }>): Promise<{ error?: string }> {
  const o = await getOrder(orderId);
  const job = o?.fulfilment.job;
  if (!o || !job || job.partner_id !== partnerAgentId) return { error: "Not found." };
  const partner = await partnerOf(partnerAgentId);
  if (!partner) return { error: "Not found." };
  return act(o, job, partner);
}

/** The courier's notification for this job is answered. */
async function resolveJobNotice(o: OrderRow, partner: Partner) {
  const topic = await jobTopic(o.id, partner.owner_id);
  if (topic) await adminClient().from("notices").update({ resolved_at: new Date().toISOString() }).eq("user_id", partner.owner_id).eq("link", topicLink(topic)).is("resolved_at", null);
}

/** Accept: the customer hears who's bringing it. Decline: the business is told at once. */
export const answerJob = (orderId: string, partnerAgentId: string, accept: boolean) => byPartner(orderId, partnerAgentId, async (o, job, partner) => {
  if (job.status !== "offered") return { error: job.status === "accepted" ? "You've already accepted this job." : "This job is no longer available." };
  if (Date.parse(job.answer_by) < Date.now()) return { error: "It's too late to answer: the business was told." };
  if (o.status !== "accepted") return { error: "This order has changed: the job is no longer available." };
  const name = partner.display_name.slice(0, 40);
  const moved = await moveJob(o, "offered", { status: accept ? "accepted" : "declined" }, accept ? { courier: { own: false, name } } : {});
  if (!moved) return { error: "This job was already answered." };
  await resolveJobNotice(o, partner);
  if (accept) {
    await jobState(o.id, partner.owner_id, "job_accepted");
    await announce(moved, "courier_booked");
    await tellBusiness(o, `🛵 ${name} accepted the delivery.`);
  } else {
    await jobState(o.id, partner.owner_id, "job_declined");
    await tellBusiness(o, `⚠️ ${name} can't take ${o.shared.name ? `${o.shared.name}'s` : "this"} delivery. Deliver it yourself, or book another courier ("Courier booked?" on the order card).`, true);
  }
  return {};
});

/** Picked up: on its way to the customer, arriving in about `minutes`. */
export const jobPickedUp = (orderId: string, partnerAgentId: string, minutes: number) => byPartner(orderId, partnerAgentId, async (o, job, partner) => {
  if (job.status !== "accepted") return { error: "Accept the job first." };
  if (o.status !== "accepted") return { error: o.status === "ready" ? "It's already on its way." : "This order has changed." };
  const r = await markReady(o.id, o.business_agent_id, minutes, { name: partner.display_name.slice(0, 40) });
  if (r.error) return r;
  await jobState(o.id, partner.owner_id, "job_on_way");
  return {};
});

/** Delivered: done for everyone. */
export const jobDelivered = (orderId: string, partnerAgentId: string) => byPartner(orderId, partnerAgentId, async (o, job) => {
  if (job.status !== "accepted") return { error: "Accept the job first." };
  if (o.status !== "ready") return { error: o.status === "collected" ? "It's already delivered." : "Mark it picked up first." };
  return markCollected(o.id, o.business_agent_id);
});

/** The order was delivered (by the courier, or marked so by the business): the courier's topic is done too. */
export async function jobFinished(o: OrderRow): Promise<void> {
  const job = o.fulfilment.job;
  if (!job || job.status !== "accepted") return;
  const partner = await partnerOf(job.partner_id);
  if (partner) await jobState(o.id, partner.owner_id, "job_delivered");
}

/** Jobs not answered in 10 minutes: the business is told at once, and the courier's topic closes. */
export async function expireUnansweredJobs(now = new Date(), /** One business only (tests). */ only?: string): Promise<number> {
  let query = adminClient().from("orders").select("*").eq("fulfilment->job->>status", "offered").lt("fulfilment->job->>answer_by", now.toISOString());
  if (only) query = query.eq("business_agent_id", only);
  const { data } = await query.limit(50);
  let n = 0;
  for (const o of (data ?? []) as unknown as OrderRow[]) {
    const moved = await moveJob(o, "offered", { status: "missed" });
    if (!moved) continue;
    n++;
    const partner = await partnerOf(o.fulfilment.job!.partner_id);
    if (partner) {
      await resolveJobNotice(o, partner);
      await jobState(o.id, partner.owner_id, "job_missed");
      const topic = await jobTopic(o.id, partner.owner_id);
      if (topic) await postMessage({ conversationId: topic.conversation_id, threadId: topic.id, from: "agent", agentId: partner.id, content: "⌛ This job wasn't accepted in 10 minutes, so the business was told.", metadata: { kind: "order_update", order_id: o.id, event: "job_missed" } });
    }
    await tellBusiness(o, `⚠️ ${partner?.display_name ?? "Your courier partner"} didn't answer in 10 minutes. Deliver ${o.shared.name ? `${o.shared.name}'s order` : "it"} yourself, or book another courier ("Courier booked?" on the order card).`, true);
  }
  return n;
}

export type JobCard = {
  status: Job["status"]; order_status: string; answer_by: string;
  business: { name: string; handle: string; address: string | null };
  /** "19:30–19:45" (with the day if not today). */
  due: string | null;
  district: string | null;
  items: number;
  /** Once accepted: who and where (the customer's address and phone are shared with the courier for this delivery only). */
  dropoff: { name: string | null; address: string | null; phone: string | null; instructions: string | null; removed: boolean } | null;
  eta: string | null;
};

/** The job, for the courier it was offered to: where and when; the customer's details only once accepted. */
export async function jobCard(orderId: string, partnerAgentId: string): Promise<JobCard | null> {
  const o = await getOrder(orderId);
  const job = o?.fulfilment.job;
  if (!o || !job || job.partner_id !== partnerAgentId) return null;
  const [{ data: business }, settings] = await Promise.all([adminClient().from("agents").select("display_name, handle, business_info").eq("id", o.business_agent_id).single(), orderingOf(o.business_agent_id)]);
  const when = whenOf(o.fulfilment);
  const clock = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  const a = o.shared.address;
  return {
    status: job.status, order_status: o.status, answer_by: job.answer_by,
    business: { name: business?.display_name ?? "", handle: business?.handle ?? "", address: (business?.business_info as { address?: string } | null)?.address ?? null },
    due: when ? timesLabel(when, settings.timezone, new Date()) : null,
    district: o.fulfilment.district ?? null,
    items: o.lines.filter((l) => !l.variant_id.startsWith("gid://agentme/Delivery/")).reduce((n, l) => n + l.quantity, 0),
    dropoff: job.status === "accepted" ? { name: o.shared.name ?? null, address: a ? addressLine(a) : null, phone: o.shared.phone ?? null, instructions: a?.instructions || null, removed: Boolean(o.personal_removed_at) } : null,
    eta: o.fulfilment.eta ? clock(o.fulfilment.eta) : null,
  };
}
