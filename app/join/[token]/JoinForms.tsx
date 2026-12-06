"use client";

import { useActionState, useState } from "react";
import { AVATARS } from "@/lib/avatars";
import { Avatar } from "@/components/Avatar";
import { MAX_NAME, MIN_NAME } from "@/lib/social/limits";
import { HANDLE_MAX, HANDLE_MIN, HANDLE_RULE } from "@/lib/policy/handles";
import { joinAsGuestAction, joinPlanAction, type JoinState } from "./actions";

/** "Join plan" for people who already have an account. */
export function JoinButton({ token }: { token: string }) {
  const [state, action, pending] = useActionState<JoinState, FormData>(() => joinPlanAction(token), undefined);
  return (
    <form action={action} className="space-y-2">
      <button className="btn-primary w-full" disabled={pending}>{pending ? "Joining…" : "Join this plan"}</button>
      {state?.error && <p role="alert" className="text-sm text-danger">{state.error}</p>}
      {state?.notice && <p role="status" className="text-sm text-muted" data-testid="join-requested">{state.notice}</p>}
    </form>
  );
}

const toHandle = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, HANDLE_MAX);

/** Guest: just a name (and an address), no email or password. */
export function GuestForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(joinAsGuestAction.bind(null, token), undefined);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [edited, setEdited] = useState(false);
  const [avatar, setAvatar] = useState(AVATARS[0]);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="avatar" value={avatar} />
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <label className="label" htmlFor="display_name">Your name <span className="font-normal text-muted">· required</span></label>
          <span className={`text-xs tabular-nums ${name.length >= MAX_NAME - 5 ? "text-amber-600 dark:text-amber-400" : "text-muted"}`}>
            {name.length} / {MAX_NAME}
          </span>
        </div>
        <input
          className="input"
          id="display_name"
          name="display_name"
          required
          minLength={MIN_NAME}
          maxLength={MAX_NAME}
          autoComplete="given-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!edited) setHandle(toHandle(e.target.value));
          }}
        />
      </div>
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <label className="label" htmlFor="handle">Your address <span className="font-normal text-muted">· required</span></label>
          <span className={`text-xs tabular-nums ${handle.length >= HANDLE_MAX - 3 ? "text-amber-600 dark:text-amber-400" : "text-muted"}`} aria-live="polite">
            {handle.length} / {HANDLE_MAX}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <span className="text-muted">@</span>
          <input
            className="input"
            id="handle"
            name="handle"
            required
            minLength={HANDLE_MIN}
            maxLength={HANDLE_MAX}
            aria-describedby="join-handle-help"
            value={handle}
            onChange={(e) => {
              setEdited(true);
              setHandle(e.target.value.toLowerCase().slice(0, HANDLE_MAX));
            }}
          />
        </div>
        <p id="join-handle-help" className="hint mt-1">{HANDLE_RULE}</p>
      </div>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Avatar">
        {AVATARS.slice(0, 8).map((a) => (
          <button
            key={a}
            type="button"
            role="radio"
            aria-checked={avatar === a}
            onClick={() => setAvatar(a)}
            className={`rounded-xl px-2 py-1 text-2xl ${avatar === a ? "bg-accent-soft ring-2 ring-accent" : ""}`}
            aria-label={`Avatar ${a}`}
          >
            <Avatar value={a} />
          </button>
        ))}
      </div>
      {state?.error && <p role="alert" className="text-sm text-danger">{state.error}</p>}
      <button className="btn-primary w-full" disabled={pending}>{pending ? "Joining…" : "Join as a guest"}</button>
      <p className="hint">No email or password needed. You can save your account later.</p>
    </form>
  );
}
