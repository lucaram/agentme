import { adminClient } from "@/lib/supabase/admin";
import { passkeysOf } from "@/lib/passkeys/webauthn";
import { listAddresses } from "@/lib/ordering/buyer";
import { addressLine } from "@/lib/ordering/delivery";
import { SettingsCard } from "@/components/SettingsCard";
import { PasskeysManager } from "../passkeys/PasskeysManager";
import { AddressBook } from "../addresses/AddressBook";

/**
 * Orders & payments, inside its card on the Settings page: how you approve orders (your passkeys),
 * where they're delivered (your addresses), and which businesses can send you offers. Cards open in
 * place, one at a time. Links to #passkeys, #addresses or #offers open the right one.
 */
export async function OrdersPaymentsCards({ userId }: { userId: string }) {
  const user = { id: userId };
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
    <section className="space-y-2" aria-label="Orders & payments">
    <SettingsCard id="passkeys" name="orders" icon="🔑" title="Approving orders" testId="orders-passkeys" addLabel="＋ Add a passkey"
      value={keys.length ? `${count(keys.length, "passkey", "passkeys")} · Face ID, a fingerprint or your PIN` : ""}>
      <p className="text-xs text-muted">Approve orders your agent prepares with Face ID, a fingerprint or your device PIN. Your device keeps the key; AGENTME only checks the signature.</p>
      <PasskeysManager keys={keys.map((k) => ({ id: k.id, name: k.name, created_at: k.created_at, last_used_at: k.last_used_at }))} />
    </SettingsCard>
    <SettingsCard id="addresses" name="orders" icon="📍" title="Delivery addresses" testId="orders-addresses"
      value={addresses.length ? `${count(addresses.length, "address", "addresses")} · private; shared only inside a delivery order you approve` : ""}>
      <p className="text-xs text-muted">Private to you. A business gets an address and its phone number only inside a delivery order you approve, and they&apos;re removed from the order after 90 days.</p>
      <AddressBook {...book} part="addresses" />
    </SettingsCard>
    <SettingsCard id="offers" name="orders" icon="📣" title="Offers from businesses" testId="orders-offers"
      value={offers.length ? `${count(offers.length, "business", "businesses")} can send you offers` : "No business can send you offers"}>
      <AddressBook {...book} part="offers" />
    </SettingsCard>
    </section>
  );
}
