"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import { ApproveFromDevice } from "./ApproveFromDevice";
import { deviceChallengeAction, deviceLoginAction, beginPasskeyLoginAction, finishPasskeyLoginAction } from "./device-actions";
import { deviceMessage, forgetKey, keepKey, markSignedOut, newDeviceKey, renameKey, signWith, signedOutHere, storedKeys, unlockName, type StoredKey } from "@/lib/client/device-key";

/**
 * Signing in without a password. With this device's key: silently, as soon as the page opens (or "Continue
 * as Luca" after signing out on purpose). Without one: "Continue with Face ID" uses a passkey, and this
 * device gets its own key for next time.
 */
export function DeviceSignIn({ next, signedOut, forgot }: { next: string; signedOut: boolean; /** The key this device just logged out with (already revoked): deleted here too. */ forgot: string | null }) {
  const [keys, setKeys] = useState<StoredKey[]>([]);
  const [status, setStatus] = useState<"checking" | "idle" | "busy">("checking");
  const [signingAs, setSigningAs] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unlock, setUnlock] = useState("your device");
  const [webauthn, setWebauthn] = useState(false);

  const done = () => { markSignedOut(false); window.location.assign(next); };

  const withKey = async (key: StoredKey) => {
    setStatus("busy"); setError(null); setSigningAs(key.name ?? (key.handle ? `@${key.handle}` : "you"));
    const challenge = await deviceChallengeAction();
    if ("error" in challenge) { setStatus("idle"); setSigningAs(null); return setError(challenge.error); }
    try {
      const signature = await signWith(key.privateKey, deviceMessage("device-login", challenge.challenge));
      const result = await deviceLoginAction({ keyId: key.id, challengeId: challenge.challengeId, signature });
      if ("error" in result) {
        if ("forget" in result && result.forget) { await forgetKey(key.id); setKeys(await storedKeys()); }
        setStatus("idle"); setSigningAs(null);
        return setError(result.error);
      }
      await renameKey(key.id, result.handle, result.name);
      done();
    } catch {
      setStatus("idle"); setSigningAs(null);
      setError("This device couldn't sign you in. Use your passkey instead.");
    }
  };

  const withPasskey = async () => {
    setStatus("busy"); setError(null);
    const begun = await beginPasskeyLoginAction();
    if ("error" in begun) { setStatus("idle"); return setError(begun.error); }
    let response;
    try {
      response = await startAuthentication({ optionsJSON: begun.options });
    } catch {
      return setStatus("idle"); // cancelled, or no passkey here
    }
    // This device gets its own key, so next time it signs in by itself. Not when the passkey was on another
    // device (a phone, via its QR code): that's typically someone else's computer, so nothing stays behind.
    const key = response.authenticatorAttachment === "cross-platform" ? null : await newDeviceKey();
    const device = key ? { jwk: key.jwk, signature: await signWith(key.privateKey, deviceMessage("passkey-login", begun.options.challenge)), label: begun.label } : undefined;
    const result = await finishPasskeyLoginAction({ challengeId: begun.challengeId, response, device });
    if ("error" in result) { setStatus("idle"); return setError(result.error); }
    if (key && result.keyId) await keepKey(key, { keyId: result.keyId, userId: result.userId, handle: result.handle, name: result.name });
    done();
  };

  useEffect(() => {
    let live = true;
    (async () => {
      if (signedOut) markSignedOut(true);
      if (forgot) await forgetKey(forgot);
      const found = await storedKeys();
      if (!live) return;
      setUnlock(unlockName());
      setWebauthn(browserSupportsWebAuthn());
      setKeys(found);
      // Opening AGENTME signs you in, unless you signed out on purpose here.
      if (found.length && !signedOutHere()) await withKey(found[0]);
      else setStatus("idle");
    })();
    return () => { live = false; };
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (signingAs && status === "busy") return <p className="text-sm text-muted" role="status" data-testid="device-signing-in">Signing you in as {signingAs}…</p>;
  if (status === "checking") return <p className="text-sm text-muted" role="status">Checking this device…</p>;
  return (
    <div className="space-y-3" data-testid="device-sign-in">
      {keys.map((key) => (
        <button key={key.id} type="button" className="btn-primary w-full" disabled={status === "busy"} onClick={() => withKey(key)} data-testid="continue-as">
          Continue as {key.name ?? (key.handle ? `@${key.handle}` : "your account")}{key.name && key.handle ? ` (@${key.handle})` : ""}
        </button>
      ))}
      {webauthn && (
        <button type="button" className={`${keys.length ? "btn-ghost border border-border" : "btn-primary"} w-full`} disabled={status === "busy"} onClick={withPasskey} data-testid="passkey-sign-in">
          {status === "busy" ? "…" : `Continue with ${unlock}`}
        </button>
      )}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {/* A new device: approve it from one you already use (the number it shows, then Face ID there). */}
      <ApproveFromDevice next={next} />
      {/* Every device lost (and no backed-up passkey): a trusted person helps. */}
      <Link href="/recover" className="block text-center text-xs text-muted hover:underline" data-testid="recover-link">Lost all your devices?</Link>
    </div>
  );
}
