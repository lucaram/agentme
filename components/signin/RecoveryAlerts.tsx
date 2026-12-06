"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { cancelRecoveryAction, giveRecoveryCodeAction, refuseRecoveryAction } from "@/app/(app)/recovery-actions";
import { withFaceId } from "@/lib/client/face-id";
import { unlockName } from "@/lib/client/device-key";
import { LocalTime } from "@/components/LocalTime";
import type { HelpRequest, OngoingRecovery } from "@/lib/signin/recovery";

const noChange = () => () => {};

/**
 * Getting back in with a trusted person, on devices already signed in (both arrive live):
 * - your account is being recovered (a trusted person's code was entered): "Not you? Cancel it";
 * - you're someone's trusted person and they're asking: "Is Luca with you?", your Face ID, then a code.
 */
export function RecoveryAlerts({ ongoing, toHelp }: { ongoing: OngoingRecovery[]; toHelp: HelpRequest[] }) {
  // Kept here: once stopped, the recovery leaves the list at once (live), and this still says so.
  const [stopped, setStopped] = useState<string | null>(null);
  const said = (message: string) => { setStopped(message); setTimeout(() => setStopped(null), 6000); };
  return (
    <>
      {stopped && <p className="mx-4 mt-3 rounded-xl border border-accent/40 bg-accent-soft px-3 py-2 text-sm" role="status" data-testid="recovery-stopped">{stopped}</p>}
      {ongoing.map((r) => <BeingRecovered key={r.id} recovery={r} onDone={said} />)}
      <HelpPrompt requests={toHelp} />
    </>
  );
}

function BeingRecovered({ recovery, onDone }: { recovery: OngoingRecovery; onDone: (message: string) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const cancel = async () => {
    setBusy(true);
    const result = await cancelRecoveryAction(recovery.id);
    setBusy(false);
    onDone("error" in result ? result.error : "✓ Stopped. Nobody gets into your account this way.");
    router.refresh();
  };
  return (
    <div className="mx-4 mt-3 space-y-2 rounded-xl border border-danger/60 bg-danger/10 px-3 py-2 text-sm" role="alert" data-testid="being-recovered">
      <p>⚠️ <b>Someone is getting into your account</b> on a new {recovery.label}{recovery.helper ? <>, with {recovery.helper}&apos;s help</> : null}. They&apos;ll be in on <LocalTime iso={recovery.readyAt} />.</p>
      <button type="button" className="rounded-lg bg-danger px-3 py-1 text-xs font-medium text-white disabled:opacity-50" disabled={busy} onClick={cancel}>{busy ? "…" : "Not you? Cancel it"}</button>
    </div>
  );
}

/** Like approving a new device: shown on top while someone who chose you is asking (or while their code is shown). */
function HelpPrompt({ requests }: { requests: HelpRequest[] }) {
  const router = useRouter();
  const unlock = useSyncExternalStore(noChange, unlockName, () => "Face ID");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The request being answered stays on screen with its code, even once it's no longer waiting.
  const [held, setHeld] = useState<HelpRequest | null>(null);
  const [code, setCode] = useState<string | null>(null);
  // "Not now" (to call them first, say): back when AGENTME is opened again.
  const [later, setLater] = useState<string[]>([]);
  const request = held ?? requests.find((r) => !later.includes(r.id));
  if (!request) return null;
  const close = () => { setHeld(null); setCode(null); setError(null); router.refresh(); };

  const help = async () => {
    setBusy(true); setError(null); setHeld(request);
    const result = await withFaceId(() => giveRecoveryCodeAction(request.id));
    setBusy(false);
    if ("error" in result) return setError(result.error);
    setCode(result.code);
  };
  const refuse = async () => {
    setBusy(true); setHeld(request);
    await refuseRecoveryAction(request.id);
    setBusy(false);
    close();
  };
  const faceId = unlock === "your device" ? "Face ID" : unlock;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label={`Help ${request.name} get back in`} data-testid="recovery-help">
      <div className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-raised p-5 shadow-2xl">
        {code ? (
          <>
            <div>
              <h2 className="font-semibold">Read {request.name} this code</h2>
              <p className="mt-3 text-center text-4xl font-semibold tracking-widest" data-testid="recovery-code">{code.slice(0, 3)} {code.slice(3)}</p>
            </div>
            <p className="text-sm text-danger">Only in person, or on the phone if you&apos;re sure it&apos;s their voice. Never to someone who just messages you.</p>
            <p className="hint">It works for 10 minutes, only on {request.name}&apos;s new {request.label}.</p>
            <button type="button" className="btn-primary w-full" onClick={close}>Done</button>
          </>
        ) : (
          <>
            <div>
              <h2 className="font-semibold">🛟 Help {request.name} get back in?</h2>
              <p className="text-xs text-muted">@{request.handle} · asked <LocalTime iso={request.createdAt} />{requests.length > 1 && !held ? ` · 1 of ${requests.length}` : ""}</p>
              <p className="mt-2 text-sm">{request.name} lost their devices and is signing in on a new {request.label}. <b>Are they with you, or on the phone and you&apos;re sure it&apos;s their voice?</b></p>
            </div>
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            <div className="flex flex-col gap-2">
              <button type="button" className="btn-primary w-full" disabled={busy} onClick={help}>{busy ? "…" : `Yes, it's ${request.name}: confirm with ${faceId}`}</button>
              <button type="button" className="btn-ghost w-full" disabled={busy} onClick={refuse}>No, it isn&apos;t {request.name}</button>
              <button type="button" className="text-xs text-muted underline" disabled={busy} onClick={() => { setLater([...later, request.id]); setHeld(null); setError(null); }}>Not now</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
