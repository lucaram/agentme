"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { LocalTime } from "@/components/LocalTime";
import { withFaceId } from "@/lib/client/face-id";
import { passkeyOptionsAction, removePasskeyAction, savePasskeyAction, testApprovalAction, testApprovalOptionsAction } from "./actions";

type Key = { id: string; name: string; created_at: string; last_used_at: string | null };

/** A cancelled or refused device prompt reads as such, not as an error code. */
const deviceError = (error: unknown) =>
  error instanceof Error && /NotAllowed|AbortError|cancel/i.test(`${error.name} ${error.message}`) ? "Cancelled on your device." : "Your device couldn't do that. Please try again.";

/** Your passkeys: add one, remove one, and try approving a £0.00 test order. */
export function PasskeysManager({ keys }: { keys: Key[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // Known only in the browser (the server assumes yes, so nothing jumps on load).
  const supported = useSyncExternalStore(() => () => {}, browserSupportsWebAuthn, () => true);
  const say = (ok: boolean, text: string) => setMessage({ ok, text });

  const add = () =>
    start(async () => {
      setMessage(null);
      const options = await withFaceId(() => passkeyOptionsAction());
      if ("error" in options) return say(false, options.error);
      let response;
      try {
        response = await startRegistration({ optionsJSON: options });
      } catch (error) {
        return say(false, deviceError(error));
      }
      const saved = await withFaceId(() => savePasskeyAction(response, name || "This device"));
      if (saved.error) return say(false, saved.error);
      setName("");
      say(true, "Passkey added. You'll use it to approve orders.");
      router.refresh();
    });

  const test = () =>
    start(async () => {
      setMessage(null);
      const prepared = await testApprovalOptionsAction();
      if ("error" in prepared) return say(false, prepared.error);
      let response;
      try {
        response = await startAuthentication({ optionsJSON: prepared.options });
      } catch (error) {
        return say(false, deviceError(error));
      }
      const done = await testApprovalAction(prepared.mandateId, response);
      if (done.error) return say(false, done.error);
      say(true, "✓ Signed with your passkey and checked. A changed or reused approval would be refused.");
      router.refresh();
    });

  return (
    <div className="space-y-4" data-testid="passkeys">
      {!supported && <p className="card text-sm text-danger">This browser can&apos;t use passkeys. Try a recent version of Chrome, Safari, Edge or Firefox.</p>}
      {keys.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center gap-3 px-3 py-3" data-testid="passkey">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent-soft" aria-hidden>🔑</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{k.name}</span>
                <span className="block text-xs text-muted">Added <LocalTime iso={k.created_at} />{k.last_used_at ? <> · last used <LocalTime iso={k.last_used_at} /></> : " · not used yet"}</span>
              </span>
              <button type="button" className="rounded-lg px-2 py-1 text-muted hover:bg-accent-soft hover:text-danger disabled:opacity-40" aria-label={`Remove ${k.name}`} title="Remove" disabled={pending}
                onClick={() => { if (confirm(`Remove "${k.name}"? You won't be able to approve orders with it.`)) start(async () => { const r = await withFaceId(() => removePasskeyAction(k.id)); if (r.error) say(false, r.error); else router.refresh(); }); }}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="card text-sm">No passkey yet. You&apos;ll need one to approve orders your agent prepares.</p>
      )}

      <div className="flex flex-wrap gap-2">
        <input className="input min-w-0 flex-1" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Name it, e.g. My phone" aria-label="Passkey name" />
        <button type="button" className="btn-primary" disabled={pending || !supported} onClick={add}>{pending ? "Waiting for your device…" : "Add a passkey"}</button>
      </div>

      {keys.length > 0 && (
        <div className="card space-y-2">
          <p className="text-sm font-medium">Try it</p>
          <p className="text-xs text-muted">Approve a £0.00 test order, exactly as you&apos;ll approve real ones. Nothing is ordered or paid.</p>
          <button type="button" className="btn-ghost" disabled={pending || !supported} onClick={test} data-testid="test-approval">Approve a test order</button>
        </div>
      )}
      {message && <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`} role={message.ok ? "status" : "alert"}>{message.text}</p>}
    </div>
  );
}
