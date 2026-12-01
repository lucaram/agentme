import { requireAgent } from "@/lib/auth";
import { passkeysOf } from "@/lib/passkeys/webauthn";
import { SettingsHeader } from "../SettingsHeader";
import { PasskeysManager } from "./PasskeysManager";

/** Settings → Passkeys: how you approve orders your agent prepares (Face ID, fingerprint or PIN). */
export default async function PasskeysPage() {
  const { user, agent } = await requireAgent();
  const header = <SettingsHeader title="Passkeys" hint="Approve orders your agent prepares with Face ID, a fingerprint or your device PIN. Your device keeps the key; AGENTME only checks the signature." />;
  if (agent.guest) return <div className="space-y-4">{header}<p className="card text-sm">Save your account first, then set up a passkey.</p></div>;
  if (user.businessRole === "staff") return <div className="space-y-4">{header}<p className="card text-sm">Switch to your personal account to manage your passkeys.</p></div>;
  const keys = await passkeysOf(user.id);
  return (
    <div className="space-y-4">
      {header}
      <PasskeysManager keys={keys.map((k) => ({ id: k.id, name: k.name, created_at: k.created_at, last_used_at: k.last_used_at }))} />
    </div>
  );
}
