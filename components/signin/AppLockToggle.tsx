"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setAppLockAction } from "@/app/(app)/face-id-actions";
import { withFaceId } from "@/lib/client/face-id";

/** Settings → Devices: "Ask for Face ID when opening AGENTME" (off unless you turn it on; Face ID to change it). */
export function AppLockToggle({ on, canUse }: { on: boolean; canUse: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Shows the new choice at once; back to the saved one if it couldn't be saved.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const checked = chosen ?? on;
  return (
    <div className="space-y-1 rounded-xl border border-border p-3" data-testid="app-lock-setting">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={checked} disabled={pending || (!canUse && !checked)}
          onChange={(event) => {
            const next = event.target.checked;
            setError(null);
            setChosen(next);
            start(async () => {
              const result = await withFaceId(() => setAppLockAction(next));
              if ("error" in result) { setError(result.error); setChosen(null); }
              router.refresh();
            });
          }} />
        <span>
          🔒 Ask for Face ID when opening AGENTME
          <span className="block hint">{canUse ? "On every device you use, when you open AGENTME and again after 15 minutes away." : "Set up Face ID on this device first (sign in with it, or accept “Sign in faster on this device”)."}</span>
        </span>
      </label>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}
