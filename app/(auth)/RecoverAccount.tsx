"use client";

import { useEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { beginFinishRecoveryAction, enterRecoveryCodeAction, finishRecoveryAction, recoveryChallengeAction, recoveryStatusAction, startRecoveryAction } from "./device-actions";
import { deviceMessage, forgetRecovery, keepKey, keepRecovery, markSignedOut, newDeviceKey, pendingRecovery, signWith, unlockName, type PendingRecovery } from "@/lib/client/device-key";
import { LocalTime } from "@/components/LocalTime";

type View =
  | { step: "checking" }
  | { step: "start" }
  | { step: "asking"; recovery: PendingRecovery }
  | { step: "waiting"; recovery: PendingRecovery; readyAt: string }
  | { step: "ready"; recovery: PendingRecovery }
  | { step: "ended"; message: string };

const ENDED = { cancelled: "This recovery was stopped.", expired: "This request has expired.", done: "This recovery is finished." } as const;

/**
 * Every device lost: one of your trusted people confirms it's you and reads you a code. This device keeps its
 * own key for it (until the wait is over), so it can leave and come back: the page picks up where it was.
 */
export function RecoverAccount() {
  const [view, setView] = useState<View>({ step: "checking" });
  const [handle, setHandle] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Where this device's recovery is, from the server.
  const follow = async (recovery: PendingRecovery) => {
    const status = await recoveryStatusAction(recovery.id);
    if (!status) return;
    if (status.status === "asking") setView((v) => (v.step === "asking" ? v : { step: "asking", recovery }));
    else if (status.status === "waiting") setView({ step: "waiting", recovery, readyAt: status.readyAt! });
    else if (status.status === "ready") setView({ step: "ready", recovery });
    else {
      await forgetRecovery(recovery.id);
      setView({ step: "ended", message: ENDED[status.status] });
    }
  };

  useEffect(() => {
    let live = true;
    (async () => {
      const recovery = await pendingRecovery();
      if (!live) return;
      if (recovery) await follow(recovery);
      else setView({ step: "start" });
    })();
    return () => { live = false; };
  }, []);

  // While asking (a trusted person may say no) and waiting (you may cancel it elsewhere), keep up.
  const following = view.step === "asking" || view.step === "waiting" ? view.recovery : null;
  const every = view.step === "asking" ? 5_000 : 60_000;
  useEffect(() => {
    if (!following) return;
    const timer = setInterval(() => { void follow(following); }, every);
    return () => clearInterval(timer);
  }, [following, every]);

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(null);
    const key = await newDeviceKey();
    if (!key) { setBusy(false); return setError("This browser can't keep a key (a private window?). Try another browser."); }
    const challenge = await recoveryChallengeAction();
    if ("error" in challenge) { setBusy(false); return setError(challenge.error); }
    const signature = await signWith(key.privateKey, deviceMessage("recovery-request", challenge.challenge));
    const started = await startRecoveryAction({ handle, challengeId: challenge.challengeId, device: { jwk: key.jwk, signature, label: challenge.label } });
    setBusy(false);
    if ("error" in started) return setError(started.error);
    const recovery = { id: started.recoveryId, claimNonce: started.claimNonce, handle: handle.trim().replace(/^@/, ""), privateKey: key.privateKey, jwk: key.jwk };
    await keepRecovery(recovery);
    setView({ step: "asking", recovery: { ...recovery, createdAt: Date.now() } });
  };

  const enter = async (event: React.FormEvent) => {
    event.preventDefault();
    if (view.step !== "asking") return;
    setBusy(true); setError(null);
    const signature = await signWith(view.recovery.privateKey, deviceMessage("recovery-code", view.recovery.claimNonce));
    const result = await enterRecoveryCodeAction({ recoveryId: view.recovery.id, code, signature });
    setBusy(false); setCode("");
    if ("error" in result) { setError(result.error); return follow(view.recovery); }
    setView({ step: "waiting", recovery: view.recovery, readyAt: result.readyAt });
  };

  const finish = async () => {
    if (view.step !== "ready") return;
    setBusy(true); setError(null);
    const { recovery } = view;
    const begun = await beginFinishRecoveryAction(recovery.id);
    if ("error" in begun) { setBusy(false); setError(begun.error); return follow(recovery); }
    let registration;
    try {
      registration = await startRegistration({ optionsJSON: begun.options });
    } catch {
      return setBusy(false); // cancelled
    }
    const signature = await signWith(recovery.privateKey, deviceMessage("recovery-finish", begun.options.challenge));
    const result = await finishRecoveryAction({ challengeId: begun.challengeId, registration, signature });
    if ("error" in result) { setBusy(false); return setError(result.error); }
    if (result.keyId) await keepKey({ privateKey: recovery.privateKey, jwk: recovery.jwk }, { keyId: result.keyId, userId: result.userId, handle: result.handle, name: result.name });
    await forgetRecovery(recovery.id);
    markSignedOut(false);
    // A full load, as after any sign-in: the app renders afresh with the new session.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/chats");
  };

  const startAgain = async () => {
    if (view.step === "asking") await forgetRecovery(view.recovery.id);
    setError(null); setCode(""); setView({ step: "start" });
  };

  const alert = error && <p role="alert" className="text-sm text-danger">{error}</p>;

  if (view.step === "checking") return <p className="text-sm text-muted" role="status">Checking this device…</p>;

  if (view.step === "start") {
    return (
      <form onSubmit={start} className="space-y-3" data-testid="recover-start">
        <p className="text-sm">Lost all your devices? One of your trusted people can confirm it&apos;s you.</p>
        <div>
          <label className="label" htmlFor="recover-handle">Your @address</label>
          <div className="flex gap-2">
            <input id="recover-handle" className="input min-w-0 flex-1" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="@luca" autoCapitalize="none" autoComplete="username" required />
            <button className="btn-primary shrink-0" disabled={busy || !handle.trim()}>{busy ? "…" : "Continue"}</button>
          </div>
        </div>
        {alert}
        <p className="hint">🔑 Is your passkey backed up (Apple, Google, Microsoft or a password manager)? Then you don&apos;t need this: go back and choose &ldquo;Continue with Face ID&rdquo;.</p>
      </form>
    );
  }

  if (view.step === "asking") {
    return (
      <form onSubmit={enter} className="space-y-3 rounded-2xl border border-accent/40 bg-accent-soft p-4" data-testid="recover-asking">
        <p className="text-sm">Ask one of your trusted people to open AGENTME. They&apos;ll confirm it&apos;s really you with their Face ID, then read you a 6-digit code.</p>
        <input className="input text-center text-3xl tracking-widest" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" aria-label="Code from your trusted person"
          value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="••••••" autoFocus />
        {alert}
        <button className="btn-primary w-full" disabled={busy || code.length !== 6}>{busy ? "…" : "Continue"}</button>
        <p className="hint">The code works only on this device. This request lasts an hour. <button type="button" className="underline" onClick={startAgain}>Start again</button></p>
      </form>
    );
  }

  if (view.step === "waiting") {
    return (
      <div className="space-y-2 rounded-2xl border border-border p-4" role="status" data-testid="recover-waiting">
        <p className="font-medium">✓ Code accepted. You&apos;ll be back in on <LocalTime iso={view.readyAt} />.</p>
        <p className="text-sm text-muted">For your safety, there&apos;s a wait: your devices have been told, in case it isn&apos;t you. Come back to this page then, on this device.</p>
      </div>
    );
  }

  if (view.step === "ready") {
    return (
      <div className="space-y-3 rounded-2xl border border-accent/40 bg-accent-soft p-4" data-testid="recover-ready">
        <p className="text-sm">The wait is over. Set up Face ID on this device to finish: you&apos;ll be signed in, and your other devices signed out.</p>
        {alert}
        <button type="button" className="btn-primary w-full" disabled={busy} onClick={finish}>{busy ? "…" : `Finish with ${unlockName() === "your device" ? "Face ID" : unlockName()}`}</button>
      </div>
    );
  }

  return (
    <div className="space-y-3" role="status" data-testid="recover-ended">
      <p className="text-sm">{view.message}</p>
      <button type="button" className="btn-primary w-full" onClick={() => setView({ step: "start" })}>Start again</button>
    </div>
  );
}
