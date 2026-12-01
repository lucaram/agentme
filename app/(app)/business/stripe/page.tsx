import { redirect } from "next/navigation";
import { requireBusinessPermission } from "@/lib/business/access";
import { businessStripe, onboardingLink, syncAccount } from "@/lib/payments/stripe";

/**
 * Where Stripe sends the business back after its sign-up pages: our copy of the account's status is
 * brought up to date, then back to Orders. If Stripe's link had expired, a fresh one is made.
 */
export default async function StripeReturnPage({ searchParams }: PageProps<"/business/stripe">) {
  const { agent } = await requireBusinessPermission("configure").catch(() => redirect("/business"));
  if (agent.type !== "business") redirect("/business");
  const { again } = await searchParams;
  const account = await businessStripe(agent.id);
  if (again && account) redirect(await onboardingLink(agent.id));
  if (account) await syncAccount(account.stripe_account_id).catch(() => null);
  redirect("/business#orders");
}
