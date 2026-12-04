import { requireAgent } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { passkeysOf } from "@/lib/passkeys/webauthn";
import { listAddresses } from "@/lib/ordering/buyer";
import { addressLine } from "@/lib/ordering/delivery";
import { SubFold } from "@/components/SubFold";
import { OpenFromHash } from "@/components/OpenFromHash";
import { SettingsHeader } from "../SettingsHeader";
import { PasskeysManager } from "../passkeys/PasskeysManager";
import { AddressBook } from "../addresses/AddressBook";

/**
 * Settings → Orders & payments: everything about ordering through your agent, in three parts: how you
 * approve orders (your passkeys), where they're delivered (your addresses), and which businesses can
 * send you offers. Old links (/settings/passkeys, /settings/addresses) open the right part.
 */
export default async function OrdersSettingsPage() {
  const { user, agent } = await requireAgent();
  const header = <SettingsHeader title="Orders & payments" hint="How you approve orders your agent prepares, where they're delivered, and which businesses can send you offers." />;
  if (agent.guest) return <div className="space-y-4">{header}<p className="card text-sm">Save your account first, then set up ordering.</p></div>;
  if (agent.type !== "personal" || user.businessRole === "staff") return <div className="space-y-4">{header}<p className="card text-sm">Switch to your personal account to manage how you order.</p></div>;
  const db = adminClient();
  const [keys, addresses, { data: consents }] = await Promise.all([
    passkeysOf(user.id),
    listAddresses(user.id),
    db.from("marketing_consents").select("business_agent_id, granted_at").eq("user_id", user.id).order("granted_at", { ascending: false }),
  ]);
  const ids = (consents ?? []).map((c) => c.business_agent_id);
  const { data: businesses } = ids.length ? await db.from("agents").select("id, handle, display_name").in("id", ids) : { data: [] };
  const byId = new Map((businesses ?? []).map((b) => [b.id, b]));
  const offers = (consents ?? []).map((c) => {
    const b = byId.get(c.business_agent_id);
    return { businessAgentId: c.business_agent_id, name: b?.display_name ?? "A business", handle: b?.handle ?? "", grantedAt: c.granted_at };
  });
  const book = { addresses: addresses.map((a) => ({ id: a.id, label: a.label, line: addressLine(a), phone: a.phone, instructions: a.instructions, isDefault: a.is_default })), offers };
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return (
    <div className="space-y-4">
      {header}
      <OpenFromHash />
      <SubFold id="passkeys" icon="🔑" title="Approving orders" testId="orders-passkeys"
        summary={keys.length ? `${count(keys.length, "passkey", "passkeys")} · Face ID, a fingerprint or your PIN` : "Set up a passkey to approve orders your agent prepares"}>
        <p className="text-xs text-muted">Approve orders your agent prepares with Face ID, a fingerprint or your device PIN. Your device keeps the key; AGENTME only checks the signature.</p>
        <PasskeysManager keys={keys.map((k) => ({ id: k.id, name: k.name, created_at: k.created_at, last_used_at: k.last_used_at }))} />
      </SubFold>
      <SubFold id="addresses" icon="📍" title="Delivery addresses" testId="orders-addresses"
        summary={addresses.length ? `${count(addresses.length, "address", "addresses")} · private; shared only inside a delivery order you approve` : "Add one to have orders delivered"}>
        <p className="text-xs text-muted">Private to you. A business gets an address and its phone number only inside a delivery order you approve, and they&apos;re removed from the order after 90 days.</p>
        <AddressBook {...book} part="addresses" />
      </SubFold>
      <SubFold id="offers" icon="📣" title="Offers from businesses" testId="orders-offers"
        summary={offers.length ? `${count(offers.length, "business", "businesses")} can send you offers` : "No business can send you offers"}>
        <AddressBook {...book} part="offers" />
      </SubFold>
    </div>
  );
}
