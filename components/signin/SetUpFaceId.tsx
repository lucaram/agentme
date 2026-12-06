"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { unlockName } from "@/lib/client/device-key";
import { linkThisDevice } from "@/lib/client/link-device";

const noChange = () => () => {};

/**
 * Passwords are retired: an email account that signed in with its password (one last time) sets up Face ID
 * before AGENTME opens. The app isn't sent until then. The password is deleted the moment Face ID is set up.
 * `fresh`: signed in with the password a moment ago (setting up the first Face ID needs that).
 */
export function SetUpFaceId({ name, fresh, signOut }: { name: string; fresh: boolean; signOut: () => Promise<void> }) {
  const router = useRouter();
  const unlock = useSyncExternalStore(noChange, unlockName, () => "Face ID");
  const supported = useSyncExternalStore(noChange, browserSupportsWebAuthn, () => true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = unlock === "your device" ? "Face ID" : unlock;
  const setUp = async () => {
    setBusy(true); setError(null);
    const result = await linkThisDevice();
    setBusy(false);
    if (result === "cancelled") return;
    if (result !== "done") return setError(result.error);
    router.refresh();
  };
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col items-center justify-center gap-5 px-6 text-center" data-testid="set-up-face-id">
      <span className="text-5xl" aria-hidden>🔑</span>
      <div>
        <h1 className="text-xl font-semibold">One last step, {name}</h1>
        <p className="mt-1 text-sm text-muted">AGENTME doesn&apos;t use passwords any more. Set up {label} on this device: from now on it signs you in by itself, and your password is deleted.</p>
      </div>
      {!supported ? (
        <p className="text-sm">This browser can&apos;t set up {label}. Open AGENTME in Safari, Chrome or Edge.</p>
      ) : fresh ? (
        <>
          <button type="button" className="btn-primary w-full" disabled={busy} onClick={setUp} autoFocus>{busy ? "…" : `Set up ${label}`}</button>
          <p className="hint">No {label} on this device? Choose your phone when asked.</p>
        </>
      ) : (
        <p className="text-sm">For your safety, sign in with your password once more first, then set it up straight away.</p>
      )}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <form action={signOut}><button className={fresh ? "text-xs text-muted underline" : "btn-primary w-full"}>{fresh ? "Log out" : "Sign in again"}</button></form>
    </main>
  );
}
