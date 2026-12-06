"use client";

import { useState, useSyncExternalStore } from "react";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";
import { beginSaveGuestAction, finishSaveGuestAction } from "@/app/(auth)/device-actions";
import { deviceMessage, keepKey, markSignedOut, newDeviceKey, signWith, unlockName } from "@/lib/client/device-key";

const noChange = () => () => {};

/** A guest keeps their account with Face ID: no email or password. Their plans, chats and contacts stay. */
export function SaveAccount() {
  const supported = useSyncExternalStore(noChange, browserSupportsWebAuthn, () => true);
  const unlock = useSyncExternalStore(noChange, unlockName, () => "Face ID");
  const label = unlock === "your device" ? "Face ID" : unlock;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true); setError(null);
    const key = await newDeviceKey();
    if (!key) { setBusy(false); return setError("This browser can't keep a key (a private window?). Try another browser."); }
    const begun = await beginSaveGuestAction();
    if ("error" in begun) { setBusy(false); return setError(begun.error); }
    let response: AuthenticationResponseJSON | RegistrationResponseJSON;
    try {
      // Usually a new passkey; a guest who already has one (a full account) confirms with it.
      response = begun.kind === "authenticate"
        ? await startAuthentication({ optionsJSON: begun.options as PublicKeyCredentialRequestOptionsJSON })
        : await startRegistration({ optionsJSON: begun.options as PublicKeyCredentialCreationOptionsJSON });
    } catch {
      return setBusy(false); // cancelled
    }
    const signature = await signWith(key.privateKey, deviceMessage("link", begun.options.challenge));
    const result = await finishSaveGuestAction({ challengeId: begun.challengeId, response, device: { jwk: key.jwk, signature, label: begun.label } });
    if ("error" in result) { setBusy(false); return setError(result.error); }
    if (result.keyId) await keepKey(key, { keyId: result.keyId, userId: result.userId, handle: result.handle, name: result.name });
    markSignedOut(false);
    // A full load, as after any sign-in: the app renders afresh with the saved account's session.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`${window.location.pathname}?saved=account`);
  };

  if (!supported) return <p className="text-sm">This browser can&apos;t set up {label}. Open AGENTME in Safari, Chrome or Edge to save your account.</p>;
  return (
    <div className="space-y-2">
      <button type="button" className="btn-primary" disabled={busy} onClick={save} data-testid="save-account">{busy ? "Saving…" : `Save with ${label}`}</button>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}
