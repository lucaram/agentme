import Link from "next/link";
import { Fragment } from "react";
import { z } from "zod";
import { sessionRestriction } from "@/lib/moderation/session";
import { OwnReport } from "@/lib/moderation/types";
import { SafetyCards, safetySummary, type SafetyState } from "./SafetyCards";
import { Fold } from "@/components/Fold";
import { OpenFromHash } from "@/components/OpenFromHash";
import { OrdersPaymentsCards } from "./orders/OrdersPaymentsCards";
import { adminClient } from "@/lib/supabase/admin";
import { requireAgent } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { isManagedLogin } from "@/lib/identities";
import { appearanceSummary } from "@/lib/appearance";
import { currentAppearance } from "@/lib/appearance-server";
import { platformModerator, platformOperator } from "@/lib/moderation/access";
import { listAddresses } from "@/lib/ordering/buyer";
import { passkeysOf } from "@/lib/passkeys/webauthn";
import { devicesOf } from "@/lib/signin/device-requests";
import { currentDeviceKey } from "@/lib/signin/device-cookie";
import { DevicesList } from "@/components/signin/DevicesList";
import { AppLockToggle } from "@/components/signin/AppLockToggle";
import { RecoverySettings } from "@/components/signin/RecoverySettings";
import { MAX_TRUSTED, recoveryState } from "@/lib/signin/recovery";
import { appLockOn } from "@/lib/signin/face-id";

const CONTACT_POLICY: Record<string, string> = { contacts_only: "Only contacts can reach your agent", anyone: "Anyone can reach your agent", nobody: "Nobody can reach your agent" };
const add = (text: string) => <span className="text-accent">＋ {text}</span>;
/** Parts joined with " · " (text or orange "＋" actions). */
const joined = (parts: React.ReactNode[]) => parts.map((part, i) => <Fragment key={i}>{i ? " · " : ""}{part}</Fragment>);

/** Settings: a short menu; each row shows a summary and opens its own page. */
export default async function SettingsPage() {
  const { user, agent } = await requireAgent();
  const supabase = await createClient();
  const { data: facts } = await supabase.from("agent_facts").select("disclosure");
  const personal = agent.type === "personal";
  const managedBusiness = isManagedLogin(user.email);
  const shared = (facts ?? []).filter((f) => f.disclosure === "contacts").length;
  const look = await currentAppearance();
  const platformStaff = await platformModerator();
  const operator = await platformOperator();
  // Passkeys approve orders your agent prepares (personal accounts).
  const passkeys = personal && !agent.guest ? (await passkeysOf(user.id)).length : 0;
  const addresses = personal && !agent.guest ? (await listAddresses(user.id)).length : 0;
  // Safety: whether the account is restricted (as the Account status page says), and the reports you made.
  const [restriction, ownReports] = await Promise.all([sessionRestriction(user.id), supabase.rpc("own_platform_reports", { p_offset: 0 })]);
  const reportList = z.array(OwnReport).safeParse(ownReports.data).data ?? [];
  const safety: SafetyState = {
    restriction: !restriction ? null
      : restriction.user_key !== user.id ? "Business access restricted"
      : restriction.action === "owner_restricted" ? "Business identity unavailable"
      : restriction.action === "ban" ? "Permanently banned" : "Temporarily restricted",
    reports: reportList.slice(0, 25),
    moreReports: reportList.length > 25,
  };
  // Devices you're signed in on (your own, not a business you're working as).
  const person = user.actorId ?? user.id;
  const showDevices = !agent.guest && !user.isAnonymous && !user.working && !managedBusiness;
  const [devices, thisDevice, lockOn, hasFaceId, recovery] = showDevices ? await Promise.all([devicesOf(person), currentDeviceKey(), appLockOn(person), passkeysOf(person).then((p) => p.length > 0), recoveryState(person)]) : [[], null, false, false, null];
  const here = devices.find((d) => d.id === thisDevice);
  // How you'd get back in after losing every device, and anyone asking you to be their trusted person.
  const trustedCount = recovery?.trusted.filter((t) => t.accepted).length ?? 0;
  const asked = recovery?.helping.filter((h) => !h.accepted).length ?? 0;
  const recoverySummary = !recovery ? [] : [
    ...(asked ? [<span key="asked" className="text-accent">🤝 {asked === 1 ? "1 trusted-person request" : `${asked} trusted-person requests`}</span>] : []),
    ...(recovery.backup === "backed-up" ? ["passkey backed up"] : []),
    ...(trustedCount ? [`${trustedCount} trusted ${trustedCount === 1 ? "person" : "people"}`] : []),
    ...(recovery.backup !== "backed-up" && !trustedCount ? [add("Set up recovery")] : []),
  ];
  const offers = personal && !agent.guest ? (await adminClient().from("marketing_consents").select("business_agent_id", { count: "exact", head: true }).eq("user_id", user.id)).count ?? 0 : 0;

  const rows: { href: string; icon: string; title: string; summary: React.ReactNode; testId?: string; highlight?: boolean; /** Opens in place (its cards inside) instead of going to a page. */ fold?: "orders" | "safety" | "devices" }[] = [
    ...(operator ? [{ href: "/moderation/staff", icon: "🛡️", title: "Platform staff", summary: "Grant or remove platform reviewer access" }] : []),
    ...(platformStaff ? [{ href: "/moderation", icon: "🛡️", title: "Platform moderation", summary: "Review reported messages, groups and communities" }] : []),
    {
      href: "/settings/profile",
      icon: "👤",
      title: "Profile & account",
      summary: agent.guest
        ? "You're a guest: save your account to keep it"
        : joined([`${agent.display_name} · @${agent.handle}`, ...(!managedBusiness && user.email ? [user.emailConfirmed ? "email verified" : add("Verify your email")] : [])]),
      testId: "profile-link",
      highlight: agent.guest,
    },
    ...(personal
      ? [{
          href: "/settings/about",
          icon: "🧠",
          title: "What your agent knows about you",
          summary: facts?.length
            ? `${facts.length} ${facts.length === 1 ? "topic" : "topics"}${!shared ? ", all private" : shared === facts.length ? ", all shared with your contacts' agents" : `: ${shared} shared with your contacts' agents, ${facts.length - shared} private`}`
            : "When you're free, food & drink, hobbies, where you are, and more",
          testId: "about-you-link",
        }]
      : []),
    ...(personal && !agent.guest
      ? [{
          href: "/settings/orders", icon: "🛒", title: "Orders & payments", testId: "orders-settings-link", fold: "orders" as const,
          summary: joined([
            passkeys ? `${passkeys} ${passkeys === 1 ? "passkey" : "passkeys"}` : add("Set up a passkey"),
            addresses ? `${addresses} ${addresses === 1 ? "address" : "addresses"}` : add("Add a delivery address"),
            offers ? `offers from ${offers} ${offers === 1 ? "business" : "businesses"}` : "no business offers",
          ]),
        }]
      : []),
    {
      href: "/settings/personalise",
      icon: "🎨",
      title: "Personalise",
      summary: appearanceSummary(look),
      testId: "personalise-link",
    },
    {
      href: "/settings/privacy",
      icon: "🔐",
      title: "Privacy",
      summary: [
        CONTACT_POLICY[agent.contact_policy] ?? agent.contact_policy,
        agent.group_add_policy === "nobody" ? "You approve group invites" : "Contacts can add you to groups",
        ...(personal && !agent.guest && !managedBusiness ? [agent.discoverable ? "Friends can find you" : "Friends can't find you"] : []),
      ].join(" · "),
      testId: "privacy-link",
    },
    ...(showDevices
      ? [{
          href: "/settings#devices", icon: "📱", title: "Devices", testId: "devices-settings", fold: "devices" as const,
          summary: joined([devices.length ? `${devices.length} ${devices.length === 1 ? "device" : "devices"}${here ? ` · this ${here.label}` : ""}` : "Where you're signed in", ...recoverySummary]),
        }]
      : []),
    // Account status and the reports you made, together (rarely needed; both about AGENTME's safety).
    { href: "/account-status", icon: "🛡️", title: "Safety", summary: safetySummary(safety), testId: "safety-settings", fold: "safety" as const },
  ];

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Settings</h1>
      <OpenFromHash />
      <nav aria-label="Settings" className="space-y-2">
        {rows.map((r) => r.fold ? (
          // Like the sections of My Business: it opens here, with its cards inside.
          <Fold key={r.href} id={r.fold === "orders" ? "orders-payments" : r.fold === "devices" ? "devices" : "safety"} icon={r.icon} title={r.title} summary={r.summary} testId={r.testId}>
            <div className="space-y-3 p-4 sm:p-5">
              {r.fold === "devices" ? (
                <>
                  <p className="text-xs text-muted">Each device signs in with its own key. To add one, choose &ldquo;Use a device you&apos;re already signed in on&rdquo; there, then approve it here.</p>
                  <AppLockToggle on={lockOn} canUse={hasFaceId} />
                  <DevicesList devices={devices} current={thisDevice} />
                  {recovery && <RecoverySettings {...recovery} max={MAX_TRUSTED} />}
                </>
              ) : r.fold === "orders" ? (
                <>
                  <p className="text-xs text-muted">How you approve orders your agent prepares, where they&apos;re delivered, and which businesses can send you offers.</p>
                  <OrdersPaymentsCards userId={user.id} />
                </>
              ) : (
                <>
                  <p className="text-xs text-muted">Your account&apos;s standing with AGENTME, and the reports you sent us.</p>
                  <SafetyCards state={safety} />
                </>
              )}
            </div>
          </Fold>
        ) : (
          <Link
            key={r.href}
            href={r.href}
            className={`card flex items-center gap-3 hover:bg-accent-soft ${r.highlight ? "border-accent" : ""}`}
            data-testid={r.testId}
          >
            <span className="text-xl" aria-hidden>{r.icon}</span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{r.title}</span>
              <span className="block truncate text-xs text-muted">{r.summary}</span>
            </span>
            <span className="text-accent" aria-hidden>›</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
