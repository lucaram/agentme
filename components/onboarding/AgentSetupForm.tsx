"use client";

import { useActionState, useEffect, useState } from "react";
import { checkHandle, suggestAvailableHandle, type OnboardingState } from "@/app/onboarding/actions";
import { AvatarPicker } from "@/components/profile/AvatarPicker";
import { Avatar } from "@/components/Avatar";
import { avatarsFor } from "@/lib/avatars";
import { MAX_NAME, MIN_NAME } from "@/lib/social/limits";
import { handleCandidates } from "@/lib/onboarding/details";
import { HANDLE_MAX, HANDLE_RULE, normalizeHandle } from "@/lib/policy/handles";
import { NameField } from "@/components/NameField";
import { WebsiteField, type WebsiteFill } from "@/components/business/WebsiteField";

/**
 * Shared by sign-up and "Add a business": just a name, an @address and an avatar, so the agent exists in
 * seconds. Everything else is added later, in the editors made for it (Settings → What your agent knows
 * about you; My Business). One shortcut for businesses: their website fills this in, and their agent reads
 * the rest for them to review.
 */
export function AgentSetupForm({ type, submit, suggestedHandle = "", next = "", managed = false }: {
  type: "personal" | "business"; submit: (state: OnboardingState, form: FormData) => Promise<OnboardingState>;
  suggestedHandle?: string; next?: string; managed?: boolean;
}) {
  const [state, action, pending] = useActionState(submit, undefined);
  const [name, setName] = useState("");
  const [manual, setManual] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<{ source: string; handle: string } | null>(null);
  const source = name.trim() || suggestedHandle;
  const shown = manual ?? (suggestion?.source === source ? suggestion.handle : source ? handleCandidates(source)[0] : "");
  const [status, setStatus] = useState<{ source: string; handle: string; ok: boolean; message: string } | null>(null);
  const [avatar, setAvatar] = useState(avatarsFor(type)[0]);

  useEffect(() => {
    if (!source && manual === null) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const result = manual === null ? await suggestAvailableHandle(source) : await checkHandle(manual);
        if (!live) return;
        if (manual === null) setSuggestion({ source, handle: result.handle });
        setStatus({ ...result, source, handle: result.handle });
      } catch { if (live) setStatus({ source, handle: manual ?? handleCandidates(source)[0], ok: false, message: "Couldn't check this address. Please try again." }); }
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [source, manual]);

  const fillFrom = (fill: WebsiteFill) => {
    if (fill.name) setName(fill.name.slice(0, MAX_NAME));
    if (avatarsFor(type).includes(fill.avatar)) setAvatar(fill.avatar);
  };
  const checked = status?.source === source && status.handle === shown;
  return <form action={action} className="space-y-5" aria-label={managed ? "Add a business" : "Create your agent"}>
    <input type="hidden" name="type" value={type} /><input type="hidden" name="avatar" value={avatar} /><input type="hidden" name="next" value={next} />
    {type === "business" && <WebsiteField onFilled={fillFrom} />}
    <NameField id="display_name" name={managed ? "name" : "display_name"} label={type === "business" ? "Business name" : "Your name"} max={MAX_NAME} min={MIN_NAME} value={name} onValueChange={setName} />
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <label className="label" htmlFor="handle">Agent address <span className="font-normal text-muted">· required</span></label>
        <span className={`text-xs tabular-nums ${shown.length >= HANDLE_MAX - 3 ? "text-amber-600 dark:text-amber-400" : "text-muted"}`} data-testid="handle-counter" aria-live="polite">{shown.length} / {HANDLE_MAX}</span>
      </div>
      <div className="flex items-center gap-1"><span className="text-muted">@</span><input id="handle" name="handle" className="input" required value={shown} onChange={(e) => setManual(normalizeHandle(e.target.value).slice(0, HANDLE_MAX))} autoCapitalize="none" autoComplete="off" maxLength={HANDLE_MAX} aria-describedby="handle-help" /></div>
      <p id="handle-help" className="hint mt-1">{HANDLE_RULE}</p>
      <p role="status" className={`mt-1 text-xs ${checked && !status.ok ? "text-danger" : "text-accent"}`}>{shown ? checked ? status.message : "Checking availability…" : "Suggested from your name."}</p>
    </div>
    {/* Closed, the row shows the current avatar; open, the large preview below does (one avatar on screen). */}
    <details className="group rounded-xl border border-border p-3" data-testid="avatar-choice"><summary className="cursor-pointer text-sm"><Avatar value={avatar} business={type === "business"} className="mr-2 text-xl group-open:hidden" />Change avatar</summary>
      <div className="mt-3"><AvatarPicker options={avatarsFor(type)} value={avatar} onChange={setAvatar} business={type === "business"} /></div>
    </details>
    {state?.error && <p role="alert" className="text-sm text-danger">{state.error}</p>}
    <button className="btn-primary w-full" disabled={pending || !shown || !checked || !status.ok}>{pending ? "Creating…" : managed ? "Create business" : "Create my agent"}</button>
  </form>;
}
