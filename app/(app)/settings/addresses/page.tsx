import { requireAgent } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { listAddresses } from "@/lib/ordering/buyer";
import { addressLine } from "@/lib/ordering/delivery";
import { SettingsHeader } from "../SettingsHeader";
import { AddressBook } from "./AddressBook";

/** Settings → My addresses: where your orders can be delivered, and the businesses you let send you offers. */
export default async function AddressesPage() {
  const { user, agent } = await requireAgent();
  const header = <SettingsHeader title="My addresses" hint="Private to you. A business gets an address and its phone number only inside a delivery order you approve, and they're removed from the order after 90 days." />;
  if (agent.guest) return <div className="space-y-4">{header}<p className="card text-sm">Save your account first, then add an address.</p></div>;
  if (agent.type !== "personal") return <div className="space-y-4">{header}<p className="card text-sm">Switch to your personal account to manage your addresses.</p></div>;
  const db = adminClient();
  const [addresses, { data: consents }] = await Promise.all([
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
  return (
    <div className="space-y-4">
      {header}
      <AddressBook
        addresses={addresses.map((a) => ({ id: a.id, label: a.label, line: addressLine(a), phone: a.phone, instructions: a.instructions, isDefault: a.is_default }))}
        offers={offers}
      />
    </div>
  );
}
