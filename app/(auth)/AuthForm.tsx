"use client";

import Link from "next/link";
import { useActionState, useState, type ReactNode } from "react";
import type { AuthState } from "./actions";

/**
 * Signing up or in. Face ID (a device key, a passkey) comes first. The email and password form is
 * - "open" for demo accounts on a development computer (…@agentme.test: local testing and e2e);
 * - "folded" when signing in: one last time, for email accounts that haven't set up Face ID yet;
 * - "none" when signing up: new accounts are made with Face ID only.
 */
export function AuthForm({
  mode,
  action,
  next,
  device,
  passwords,
}: {
  mode: "login" | "signup";
  action: (state: AuthState, form: FormData) => Promise<AuthState>;
  next?: string;
  /** Signing up or in with this device (Face ID / a device key), above the email form. */
  device?: ReactNode;
  passwords: "open" | "folded" | "none";
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const [unfolded, setUnfolded] = useState(false);
  const isLogin = mode === "login";
  const showForm = passwords === "open" || (passwords === "folded" && unfolded);
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">{isLogin ? "Welcome back" : "Create your account"}</h1>
      {device}
      {passwords === "folded" && !unfolded && (
        <button type="button" className="text-xs text-muted hover:underline" onClick={() => setUnfolded(true)} data-testid="use-password">Signed up with an email and password?</button>
      )}
      {showForm && (
        <>
          <p className="flex items-center gap-3 text-xs text-muted"><span className="h-px flex-1 bg-border" />{passwords === "open" ? "or with your email and password" : "one last time with your password"}<span className="h-px flex-1 bg-border" /></p>
          {passwords === "folded" && <p className="hint">Passwords are being retired: after this, you&apos;ll set up Face ID, and your password will be deleted.</p>}
          <form action={formAction} className="space-y-4">
            <input type="hidden" name="next" value={next ?? ""} />
            <div>
              <label className="label" htmlFor="email">Email</label>
              <input className="input" id="email" name="email" type="email" autoComplete="email" required />
            </div>
            <div>
              <label className="label" htmlFor="password">Password</label>
              <input
                className="input"
                id="password"
                name="password"
                type="password"
                autoComplete={isLogin ? "current-password" : "new-password"}
                minLength={isLogin ? 1 : 8}
                required
              />
            </div>
            {state?.error && <p role="alert" className="text-sm text-danger">{state.error}</p>}
            <button className="btn-primary w-full" disabled={pending}>
              {pending ? "…" : isLogin ? "Log in" : "Continue"}
            </button>
          </form>
        </>
      )}
      <p className="text-sm text-muted">
        {isLogin ? "New here? " : "Already have an agent? "}
        <Link className="text-accent underline" href={`${isLogin ? "/signup" : "/login"}${next ? `?next=${encodeURIComponent(next)}` : ""}`}>
          {isLogin ? "Create your agent" : "Log in"}
        </Link>
      </p>
    </main>
  );
}
