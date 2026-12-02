import type Stripe from "stripe";
import { readWebhook, syncAccount } from "@/lib/payments/stripe";
import { markPaid, markUnpaid } from "@/lib/orders/lifecycle";
import { disconnectedInStripe } from "@/lib/payments/disconnect";

/**
 * Stripe's notifications: payments on businesses' own accounts (Connect events) and changes to those
 * accounts. Only events signed with our webhook secret are believed. Handling is idempotent: Stripe may
 * send the same event more than once.
 */
export async function POST(request: Request) {
  const event = readWebhook(await request.text(), request.headers.get("stripe-signature"));
  if (!event) return Response.json({ error: "Invalid signature" }, { status: 400 });
  try {
    await handle(event);
  } catch (error) {
    console.error("stripe webhook failed", event.type, error instanceof Error ? error.message : error);
    return Response.json({ error: "Try again" }, { status: 500 }); // Stripe retries.
  }
  return Response.json({ received: true });
}

async function handle(event: Stripe.Event) {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object;
      if (session.payment_status !== "paid" || !session.client_reference_id) return;
      await markPaid({
        orderId: session.client_reference_id, sessionId: session.id, account: event.account ?? null,
        paymentIntentId: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null,
        amount: session.amount_total, currency: session.currency,
      });
      return;
    }
    case "checkout.session.expired":
    case "checkout.session.async_payment_failed": {
      const session = event.data.object;
      if (session.client_reference_id) await markUnpaid(session.client_reference_id);
      return;
    }
    case "account.updated":
      await syncAccount(event.data.object.id);
      return;
    // The business disconnected AGENTME from inside its Stripe account.
    case "account.application.deauthorized":
      if (event.account) await disconnectedInStripe(event.account);
      return;
    default:
      return;
  }
}
