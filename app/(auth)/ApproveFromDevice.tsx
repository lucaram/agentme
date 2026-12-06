"use client";

import { useEffect, useState } from "react";
import { claimDeviceRequestAction, createDeviceRequestAction, deviceRequestStatusAction, requestChallengeAction } from "./device-actions";
import { deviceMessage, keepKey, markSignedOut, newDeviceKey, signWith, type NewDeviceKey } from "@/lib/client/device-key";

type Waiting = { id: string; number: string; claimNonce: string; key: NewDeviceKey };

/**
 * Signing in on a new device with one you already use: type your @address, this device shows a number,
 * you enter it on your phone and confirm with Face ID. Then this device signs in (with its own key).
 */
export function ApproveFromDevice({ next }: { next: string }) {
  const [open, setOpen] = useState(false);
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<Waiting | null>(null);

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(null);
    const key = await newDeviceKey();
    if (!key) { setBusy(false); return setError("This browser can't keep a key (a private window?). Try another browser."); }
    const challenge = await requestChallengeAction();
    if ("error" in challenge) { setBusy(false); return setError(challenge.error); }
    const signature = await signWith(key.privateKey, deviceMessage("device-request", challenge.challenge));
    const request = await createDeviceRequestAction({ handle, challengeId: challenge.challengeId, device: { jwk: key.jwk, signature, label: challenge.label } });
    setBusy(false);
    if ("error" in request) return setError(request.error);
    setWaiting({ id: request.requestId, number: request.number, claimNonce: request.claimNonce, key });
  };

  // Waiting for the approval on the other device, then signing in with this device's key.
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    const timer = setInterval(async () => {
      const { status } = await deviceRequestStatusAction(waiting.id);
      if (!live || status === "pending") return;
      clearInterval(timer);
      if (status !== "approved") {
        setWaiting(null);
        return setError(status === "denied" ? "The request was blocked on your other device." : "The request expired. Please try again.");
      }
      const signature = await signWith(waiting.key.privateKey, deviceMessage("device-claim", waiting.claimNonce));
      const result = await claimDeviceRequestAction({ requestId: waiting.id, signature });
      if ("error" in result) { setWaiting(null); return setError(result.error); }
      if (result.keyId) await keepKey(waiting.key, { keyId: result.keyId, userId: result.userId, handle: result.handle, name: result.name });
      markSignedOut(false);
      window.location.assign(next);
    }, 2000);
    return () => { live = false; clearInterval(timer); };
  }, [waiting, next]);

  if (waiting) {
    return (
      <div className="space-y-3 rounded-2xl border border-accent/40 bg-accent-soft p-4 text-center" role="status" data-testid="approve-waiting">
        <p className="text-sm">On your phone, or another device where you use AGENTME, enter this number:</p>
        <p className="text-5xl font-semibold tracking-widest" data-testid="approve-number">{waiting.number}</p>
        <p className="hint">Waiting for your approval…</p>
        <button type="button" className="text-xs text-muted underline" onClick={() => setWaiting(null)}>Cancel</button>
      </div>
    );
  }
  if (!open) {
    return <button type="button" className="w-full text-sm text-accent hover:underline" onClick={() => setOpen(true)} data-testid="use-other-device">Use a device you&apos;re already signed in on</button>;
  }
  return (
    <form onSubmit={start} className="space-y-2 rounded-2xl border border-border p-4" data-testid="approve-from-device">
      <label className="label" htmlFor="approve-handle">Your @address</label>
      <div className="flex gap-2">
        <input id="approve-handle" className="input min-w-0 flex-1" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="@luca" autoCapitalize="none" autoComplete="username" required />
        <button className="btn-primary shrink-0" disabled={busy || !handle.trim()}>{busy ? "…" : "Continue"}</button>
      </div>
      <p className="hint">Your other device will ask you to confirm with the number shown here.</p>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </form>
  );
}
