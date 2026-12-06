"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { confirmFaceId } from "@/lib/client/face-id";
import { unlockName } from "@/lib/client/device-key";

const noChange = () => () => {};

/** "AGENTME is locked": shown instead of the app (which isn't sent) until Face ID in this session. */
export function AppLock({ name, signOut }: { name: string; signOut: () => Promise<void> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const unlock = useSyncExternalStore(noChange, unlockName, () => "Face ID");
  const label = unlock === "your device" ? "Face ID" : unlock;
  const open = async () => {
    setBusy(true);
    if (await confirmFaceId()) router.refresh();
    setBusy(false);
  };
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col items-center justify-center gap-5 px-6 text-center" data-testid="app-lock">
      <span className="text-5xl" aria-hidden>🔒</span>
      <div>
        <h1 className="text-xl font-semibold">AGENTME is locked</h1>
        <p className="mt-1 text-sm text-muted">Hi {name}. Use {label} to open it.</p>
      </div>
      <button type="button" className="btn-primary w-full" disabled={busy} onClick={open} autoFocus>{busy ? "…" : `Unlock with ${label}`}</button>
      <form action={signOut}><button className="text-xs text-muted underline">Log out</button></form>
    </main>
  );
}
