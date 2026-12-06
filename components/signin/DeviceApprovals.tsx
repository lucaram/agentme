"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";
import { beginApproveAction, denyRequestAction, finishApproveAction } from "@/app/(app)/device-actions";
import { unlockName } from "@/lib/client/device-key";
import { LocalTime } from "@/components/LocalTime";

const noChange = () => () => {};

type Request = { id: string; label: string; createdAt: string };

/**
 * "Sign in on a new Windows computer?": shown on your devices while a new one is asking (it arrives live).
 * You enter the number the new device shows, then Face ID. A wrong number blocks the request.
 */
export function DeviceApprovals({ requests }: { requests: Request[] }) {
  const router = useRouter();
  const [number, setNumber] = useState("");
  const unlock = useSyncExternalStore(noChange, unlockName, () => "Face ID");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // The request being answered stays on screen with its message, even once it's blocked or gone.
  const [held, setHeld] = useState<Request | null>(null);
  const request = requests.find((r) => r.id === held?.id) ?? requests[0];
  const gone = Boolean(held && !requests.some((r) => r.id === held.id));
  if (!request && !done && !(gone && error)) return null;
  const close = () => { setHeld(null); setError(null); setNumber(""); router.refresh(); };

  const finish = (message: string | null) => { setDone(message); setNumber(""); setHeld(null); setTimeout(() => { setDone(null); router.refresh(); }, message ? 3000 : 0); };

  const approve = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!request) return;
    setBusy(true); setError(null); setHeld(request);
    const begun = await beginApproveAction(request.id);
    if ("error" in begun) { setBusy(false); return setError(begun.error); }
    let response: AuthenticationResponseJSON | RegistrationResponseJSON;
    try {
      response = begun.kind === "authenticate"
        ? await startAuthentication({ optionsJSON: begun.options as PublicKeyCredentialRequestOptionsJSON })
        : await startRegistration({ optionsJSON: begun.options as PublicKeyCredentialCreationOptionsJSON });
    } catch {
      return setBusy(false); // cancelled
    }
    const result = await finishApproveAction({ challengeId: begun.challengeId, response, number });
    setBusy(false);
    if ("error" in result) { setNumber(""); return setError(result.error); }
    finish(`✓ Approved. Your ${request.label} is signing in.`);
  };

  const deny = async () => {
    if (!request) return;
    setBusy(true);
    await denyRequestAction(request.id);
    setBusy(false);
    finish("Blocked. That device can't sign in.");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="Sign in on a new device" data-testid="device-approval">
      <div className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-raised p-5 shadow-2xl">
        {done ? <p className="text-sm" role="status">{done}</p> : gone && error ? (
          <div className="space-y-3">
            <p role="alert" className="text-sm text-danger">{error}</p>
            <button type="button" className="btn-primary w-full" onClick={close}>OK</button>
          </div>
        ) : request && (
          <form onSubmit={approve} className="space-y-4">
            <div>
              <h2 className="font-semibold">🔐 Sign in on a new {request.label}?</h2>
              <p className="text-xs text-muted">Asked <LocalTime iso={request.createdAt} />{requests.length > 1 ? ` · 1 of ${requests.length} requests` : ""}</p>
              <p className="mt-1 text-sm text-muted">If it&apos;s you, enter the number shown on that device. If it isn&apos;t, tap &ldquo;It&apos;s not me&rdquo;.</p>
            </div>
            <input className="input text-center text-3xl tracking-widest" inputMode="numeric" pattern="[0-9]{2}" maxLength={2} autoComplete="one-time-code" aria-label="Number shown on the new device"
              value={number} onChange={(e) => setNumber(e.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="••" autoFocus />
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            <div className="flex flex-col gap-2">
              <button className="btn-primary w-full" disabled={busy || number.length !== 2}>{busy ? "…" : `Approve with ${unlock === "your device" ? "Face ID" : unlock}`}</button>
              <button type="button" className="btn-ghost w-full" disabled={busy} onClick={deny}>It&apos;s not me</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
