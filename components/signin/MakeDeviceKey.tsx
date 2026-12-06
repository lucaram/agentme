"use client";

import { useEffect, useState } from "react";
import { browserSupportsWebAuthn, platformAuthenticatorIsAvailable } from "@simplewebauthn/browser";
import { renameKey, storedKeys, unlockName } from "@/lib/client/device-key";
import { linkThisDevice } from "@/lib/client/link-device";

const dismissedKey = (personId: string) => `agentme:device-key-dismissed:${personId}`;
const base64url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * Once, on a device that can do Face ID / Windows Hello: "Make this device your key", so opening AGENTME
 * signs you in by itself from then on. It also keeps "Continue as …" up to date with your name and @address,
 * and tells your passkey manager the name to show (where the browser supports it).
 */
export function MakeDeviceKey({ personId, eligible, handle, name }: { personId: string; eligible: boolean; handle: string | null; name: string | null }) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlock, setUnlock] = useState("your device");

  useEffect(() => {
    let live = true;
    (async () => {
      const mine = (await storedKeys()).find((k) => k.userId === personId);
      if (mine) {
        // Keep "Continue as …" and the passkey's name current (e.g. just after onboarding).
        if (handle && (mine.handle !== handle || mine.name !== name)) {
          await renameKey(mine.id, handle, name);
          try {
            const signal = (PublicKeyCredential as unknown as { signalCurrentUserDetails?: (o: object) => Promise<void> }).signalCurrentUserDetails;
            await signal?.call(PublicKeyCredential, { rpId: window.location.hostname, userId: base64url(personId), name: `@${handle}`, displayName: name ?? `@${handle}` });
          } catch { /* not supported here */ }
        }
        return;
      }
      let dismissed = false;
      try { dismissed = localStorage.getItem(dismissedKey(personId)) === "1"; } catch { /* fine */ }
      if (!eligible || dismissed || !browserSupportsWebAuthn() || !(await platformAuthenticatorIsAvailable().catch(() => false))) return;
      if (live) { setUnlock(unlockName()); setShow(true); }
    })();
    return () => { live = false; };
  }, [personId, eligible, handle, name]);

  if (!show) return null;

  const notNow = () => { try { localStorage.setItem(dismissedKey(personId), "1"); } catch { /* fine */ } setShow(false); };

  const link = async () => {
    setBusy(true); setError(null);
    const result = await linkThisDevice();
    setBusy(false);
    if (result === "cancelled") return;
    if (result !== "done") return setError(result.error);
    setDone(true);
    setTimeout(() => setShow(false), 4000);
  };

  return (
    <div className="mx-4 mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-accent/40 bg-accent-soft px-3 py-2 text-sm" role="status" data-testid="make-device-key">
      {done ? <span>✓ This device is now your key. Opening AGENTME signs you in by itself.</span> : (
        <>
          <span className="min-w-0 flex-1">🔑 <b>Sign in faster on this device:</b> no password next time.</span>
          <button type="button" className="btn-primary px-3 py-1 text-xs" disabled={busy} onClick={link}>{busy ? "…" : `Use ${unlock}`}</button>
          <button type="button" className="text-xs text-muted hover:underline" disabled={busy} onClick={notNow}>Not now</button>
          {error && <span role="alert" className="w-full text-xs text-danger">{error}</span>}
        </>
      )}
    </div>
  );
}
