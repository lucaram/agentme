"use client";

import { useState, useSyncExternalStore } from "react";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { beginSignupAction, finishSignupAction } from "./device-actions";
import { deviceMessage, keepKey, markSignedOut, newDeviceKey, signWith, unlockName } from "@/lib/client/device-key";

const noChange = () => () => {};

/**
 * "Create your agent with Face ID": no password, email or code. The passkey (kept by your Apple, Google
 * or Microsoft account) and this device's own key are made together; then you choose your name and @address.
 */
export function DeviceSignUp({ next }: { next?: string }) {
  // Read in the browser only (the server renders without them).
  const supported = useSyncExternalStore(noChange, browserSupportsWebAuthn, () => false);
  const unlock = useSyncExternalStore(noChange, unlockName, () => "your device");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Accounts are made with Face ID only: say why there's nothing to press.
  if (!supported) return <p className="text-sm" role="status">This browser can&apos;t create a passkey. Open AGENTME in Safari, Chrome or Edge.</p>;

  const create = async () => {
    setBusy(true); setError(null);
    const key = await newDeviceKey();
    if (!key) { setBusy(false); return setError("This browser can't keep a key (a private window?). Try another browser."); }
    const begun = await beginSignupAction();
    if ("error" in begun) { setBusy(false); return setError(begun.error); }
    let registration;
    try {
      registration = await startRegistration({ optionsJSON: begun.options });
    } catch {
      return setBusy(false); // cancelled
    }
    const signature = await signWith(key.privateKey, deviceMessage("signup", begun.options.challenge));
    const result = await finishSignupAction({ challengeId: begun.challengeId, registration, device: { jwk: key.jwk, signature, label: begun.label } });
    if ("error" in result) { setBusy(false); return setError(result.error); }
    if (result.keyId) await keepKey(key, { keyId: result.keyId, userId: result.userId, handle: result.handle, name: result.name });
    markSignedOut(false);
    window.location.assign(next ? `/onboarding?next=${encodeURIComponent(next)}` : "/onboarding");
  };

  return (
    <div className="space-y-2" data-testid="device-sign-up">
      <button type="button" className="btn-primary w-full" disabled={busy} onClick={create} data-testid="create-with-device">
        {busy ? "…" : `Create your agent with ${unlock}`}
      </button>
      <p className="hint">No password, email or code: {unlock === "your device" ? "your device" : unlock} is your key.</p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}
