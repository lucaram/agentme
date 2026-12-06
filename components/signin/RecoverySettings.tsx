"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { answerTrustedRequestAction, chooseTrustedPersonAction, removeTrustedPersonAction } from "@/app/(app)/recovery-actions";
import { withFaceId } from "@/lib/client/face-id";
import type { BackupState, Helping, TrustedPerson } from "@/lib/signin/recovery";

type Candidate = { userId: string; name: string; handle: string };

/**
 * Settings → Devices: how you'd get back in if you lost every device. Your passkey, if it's backed up; and up
 * to two trusted people (contacts who accepted). Also the people who chose you, to accept or stop.
 */
export function RecoverySettings({ backup, trusted, candidates, helping, max }: { backup: BackupState; trusted: TrustedPerson[]; candidates: Candidate[]; helping: Helping[]; max: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [chosen, setChosen] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const act = (work: () => Promise<{ error: string } | object>, done?: string) => start(async () => {
    setMessage(null);
    const result = await work();
    if ("error" in result) setMessage({ ok: false, text: result.error });
    else if (done) { setMessage({ ok: true, text: done }); setTimeout(() => setMessage(null), 5000); }
    router.refresh();
  });

  return (
    <div className="space-y-3 rounded-xl border border-border p-3" data-testid="recovery-settings">
      <div>
        <h3 className="text-sm font-semibold">If you lose all your devices</h3>
        <p className="text-sm" data-testid="passkey-backup">
          {backup === "backed-up" ? "🔑 Your passkey is backed up (Apple, Google, Microsoft or a password manager): on a new device, “Continue with Face ID” gets you straight in."
            : backup === "this-device" ? <>⚠️ Your passkey isn&apos;t backed up: it&apos;s only on this device. Choose a trusted person below, or <Link href="/settings/passkeys" className="text-accent underline">add a passkey</Link> on your phone or in a password manager.</>
            : "Set up Face ID on this device first (“Sign in faster on this device”): it's how you get back in."}
        </p>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Trusted people</p>
        {trusted.length > 0 && (
          <ul className="divide-y divide-border rounded-xl border border-border" data-testid="trusted-people">
            {trusted.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{t.name} <span className="font-normal text-muted">@{t.handle}</span></span>
                  <span className={`block text-xs ${t.accepted ? "text-accent" : "text-muted"}`}>{t.accepted ? "✓ Can help you get back in" : `Waiting for ${t.name} to accept`}</span>
                </span>
                <button type="button" className="text-xs text-danger hover:underline disabled:opacity-40" disabled={pending} onClick={() => act(() => withFaceId(() => removeTrustedPersonAction(t.id)))}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        {trusted.length < max && (candidates.length ? (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (chosen) act(() => withFaceId(() => chooseTrustedPersonAction(chosen)), "Asked. They count once they accept."); setChosen(""); }}>
            <select className="input min-w-0 flex-1" value={chosen} onChange={(e) => setChosen(e.target.value)} aria-label="Choose a trusted person">
              <option value="">Choose a contact…</option>
              {candidates.map((c) => <option key={c.userId} value={c.userId}>{c.name} (@{c.handle})</option>)}
            </select>
            <button className="btn-primary shrink-0" disabled={pending || !chosen}>{pending ? "…" : "Add"}</button>
          </form>
        ) : !trusted.length && <p className="hint">Your trusted people come from your contacts: add someone you know well first.</p>)}
        <p className="hint">Up to {max}, such as family. They confirm it&apos;s you and give you a code; you&apos;re back in 24 hours later (7 days if you own a business), and your devices are told, in case it isn&apos;t you.</p>
      </div>

      {helping.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">People who chose you</p>
          <ul className="divide-y divide-border rounded-xl border border-border" data-testid="helping">
            {helping.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{h.name} <span className="font-normal text-muted">@{h.handle}</span></span>
                  <span className="block text-xs text-muted">{h.accepted ? "You can help them get back in" : "Asked you to be their trusted person"}</span>
                </span>
                {h.accepted
                  ? <button type="button" className="text-xs text-muted hover:underline disabled:opacity-40" disabled={pending} onClick={() => act(() => answerTrustedRequestAction(h.id, false))}>Stop</button>
                  : <>
                      <button type="button" className="btn-primary px-3 py-1 text-xs" disabled={pending} onClick={() => act(() => answerTrustedRequestAction(h.id, true))}>Accept</button>
                      <button type="button" className="text-xs text-muted hover:underline disabled:opacity-40" disabled={pending} onClick={() => act(() => answerTrustedRequestAction(h.id, false))}>Decline</button>
                    </>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {message && <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`} role={message.ok ? "status" : "alert"}>{message.text}</p>}
    </div>
  );
}
