import "server-only";
import Stripe from "stripe";
import { adminClient } from "@/lib/supabase/admin";
import { env } from "@/lib/env";

/**
 * Stripe Connect, the way AGENTME uses it: each business connects its own full Stripe account (its own
 * dashboard; it handles its refunds and disputes) and customers pay the business directly ("direct
 * charges" on the business's account). AGENTME takes no fee and never sees card details.
 */
export const paymentsConfigured = () => Boolean(process.env.STRIPE_SECRET_KEY?.trim());

let cached: { key: string; client: Stripe } | undefined;
export function stripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new Error("Payments aren't set up (STRIPE_SECRET_KEY).");
  const base = process.env.STRIPE_API_BASE;
  const cacheKey = `${key}|${base ?? ""}`;
  if (cached?.key !== cacheKey) {
    const url = base ? new URL(base) : null;
    cached = {
      key: cacheKey,
      client: new Stripe(key, {
        ...(url ? { host: url.hostname, port: url.port, protocol: url.protocol.replace(":", "") as "http" | "https" } : {}),
        maxNetworkRetries: 1, timeout: 20_000, telemetry: false, appInfo: { name: "AGENTME" },
      }),
    };
  }
  return cached.client;
}

const app = () => env.appUrl.replace(/\/$/, "");

export type BusinessStripe = { stripe_account_id: string; charges_enabled: boolean; details_submitted: boolean };

/** The business's connected Stripe account (null when it has none, or disconnected it). */
export async function businessStripe(agentId: string): Promise<BusinessStripe | null> {
  const { data } = await adminClient().from("business_stripe").select("stripe_account_id, charges_enabled, details_submitted").eq("agent_id", agentId).is("disconnected_at", null).maybeSingle();
  return data;
}

/** Its Stripe account even when disconnected (reconnecting uses the same one). */
async function anyBusinessStripe(agentId: string) {
  const { data } = await adminClient().from("business_stripe").select("stripe_account_id, disconnected_at").eq("agent_id", agentId).maybeSingle();
  return data;
}

/** Did this business disconnect its Stripe account (from AGENTME or from inside Stripe)? */
export async function stripeDisconnected(agentId: string): Promise<boolean> {
  return Boolean((await anyBusinessStripe(agentId))?.disconnected_at);
}

/** Can this (Accounts v2) account take card payments yet, and has the business been through sign-up? */
function statusOf(account: Stripe.V2.Core.Account) {
  const card = account.configuration?.merchant?.capabilities?.card_payments?.status;
  return { charges_enabled: card === "active", details_submitted: card === "active" || card === "pending" };
}

/** Keep our copy of whether the business's account can take payments. */
export async function syncAccount(accountId: string): Promise<BusinessStripe | null> {
  const account = await stripe().v2.core.accounts.retrieve(accountId, { include: ["configuration.merchant"] });
  const { data } = await adminClient().from("business_stripe")
    .update({ ...statusOf(account), updated_at: new Date().toISOString() })
    .eq("stripe_account_id", accountId).select("stripe_account_id, charges_enabled, details_submitted").maybeSingle();
  return data;
}

/**
 * The link to Stripe's own sign-up pages for this business: its account is created the first time
 * (Stripe's Accounts v2), and the same account is used afterwards.
 */
export async function onboardingLink(agentId: string, displayName?: string): Promise<string> {
  // Reconnecting: the same Stripe account as before.
  const before = await anyBusinessStripe(agentId);
  if (before?.disconnected_at) await adminClient().from("business_stripe").update({ disconnected_at: null, updated_at: new Date().toISOString() }).eq("agent_id", agentId);
  let row = await businessStripe(agentId);
  if (!row) {
    const account = await stripe().v2.core.accounts.create({
      ...(displayName ? { display_name: displayName.slice(0, 100) } : {}),
      // The business controls its account: its own full Stripe dashboard; Stripe charges it its fees and
      // covers losses (a "Standard"-style account). It takes card payments, in pounds by default.
      dashboard: "full",
      identity: { country: "gb" },
      configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
      defaults: { currency: "gbp", responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
      metadata: { agentme_agent_id: agentId },
      include: ["configuration.merchant"],
    }, { idempotencyKey: `connect-${agentId}` });
    const { error } = await adminClient().from("business_stripe").insert({ agent_id: agentId, stripe_account_id: account.id, ...statusOf(account) });
    if (error && error.code !== "23505") throw new Error("Couldn't save the Stripe account.");
    row = await businessStripe(agentId);
    if (!row) throw new Error("Couldn't save the Stripe account.");
  }
  const link = await stripe().v2.core.accountLinks.create({
    account: row.stripe_account_id,
    use_case: { type: "account_onboarding", account_onboarding: { refresh_url: `${app()}/business/stripe?again=1`, return_url: `${app()}/business/stripe` } },
  });
  return link.url;
}

export type CheckoutLine = { title: string; quantity: number; unit_amount: number };

/** A Stripe payment page for one order, on the business's own account (no AGENTME fee). Expires in 30 minutes. */
export async function createCheckout(order: { id: string; stripe_account_id: string; currency: string; lines: CheckoutLine[]; returnTo?: string }) {
  // Back to the order's My Agent topic (an app path only), or its receipt.
  const back = order.returnTo && /^\/chats\/[0-9a-f-]{36}\?t=[0-9a-f-]{36}$/.test(order.returnTo) ? order.returnTo : `/orders/${order.id}`;
  const join = back.includes("?") ? "&" : "?";
  return stripe().checkout.sessions.create({
    mode: "payment",
    line_items: order.lines.map((l) => ({ quantity: l.quantity, price_data: { currency: order.currency.toLowerCase(), unit_amount: l.unit_amount, product_data: { name: l.title.slice(0, 250) } } })),
    client_reference_id: order.id,
    metadata: { agentme_order_id: order.id },
    payment_intent_data: { metadata: { agentme_order_id: order.id } },
    success_url: `${app()}${back}${join}paid=${order.id}`,
    cancel_url: `${app()}${back}${join}back=${order.id}`,
    expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
  }, { stripeAccount: order.stripe_account_id, idempotencyKey: `checkout-${order.id}` });
}

/** Close a payment page nobody paid on (the order was cancelled). Already closed or paid: nothing to do. */
export async function expireCheckout(accountId: string, sessionId: string) {
  try {
    await stripe().checkout.sessions.expire(sessionId, {}, { stripeAccount: accountId });
  } catch (error) {
    // Already expired, completed or gone: nothing to close.
    console.warn("checkout not expired", sessionId, error instanceof Error ? error.message : error);
  }
}

/** Refund a paid order in full, on the business's account (once: the same order can't be refunded twice). */
export async function refundPayment(order: { id: string; stripe_account_id: string; payment_intent_id: string }) {
  return stripe().refunds.create({ payment_intent: order.payment_intent_id, metadata: { agentme_order_id: order.id } }, { stripeAccount: order.stripe_account_id, idempotencyKey: `refund-${order.id}` });
}

/** A webhook from Stripe, checked against our signing secret (anything else is refused). */
export function readWebhook(body: string, signature: string | null): Stripe.Event | null {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret || !signature) return null;
  try {
    return stripe().webhooks.constructEvent(body, signature, secret);
  } catch {
    return null;
  }
}
