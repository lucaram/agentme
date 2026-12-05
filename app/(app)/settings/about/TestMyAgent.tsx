"use client";

import { useRef, useState, useTransition } from "react";
import { testMyAgentAction } from "./actions";
import type { TestResult } from "@/lib/agents/test-personal";

const SCENARIOS = [
  { id: "dinner", label: "Plan dinner on Saturday evening" },
  { id: "coffee", label: "Coffee one morning this week" },
  { id: "weekend", label: "Something fun this weekend" },
  { id: "tip", label: "Know a good Italian restaurant?" },
  { id: "question", label: "Are you buying a car?" },
];

/**
 * "Test your agent" (personal), like the business one: ask as one of your contacts' agents would, and see
 * exactly what your agent answers (or whether it asks you first), with what it used and what it kept back.
 */
export function TestMyAgent() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, start] = useTransition();
  const [asked, setAsked] = useState<string | null>(null);
  const [own, setOwn] = useState("");
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (label: string, ask: { scenario?: string; question?: string }) => start(async () => {
    setAsked(label); setError(null); setResult(null);
    const r = await testMyAgentAction(ask);
    if ("error" in r) setError(r.error); else setResult(r);
  });
  const chip = "rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium transition hover:border-accent hover:text-accent disabled:opacity-50";
  return <>
    <button type="button" className="btn-primary shrink-0" onClick={() => dialog.current?.showModal()} data-testid="test-my-agent">Test your agent</button>
    <dialog ref={dialog} aria-labelledby="test-my-agent-title" className="m-auto w-[min(95vw,40rem)] rounded-2xl border border-border bg-surface p-6 text-foreground backdrop:bg-black/50">
      <div className="mb-3 flex items-center justify-between gap-4">
        <h2 id="test-my-agent-title" className="font-semibold">Test your agent</h2>
        <button type="button" className="btn-ghost" aria-label="Close agent test" onClick={() => dialog.current?.close()}>✕</button>
      </div>
      <p className="hint mb-4">Ask as one of your contacts&apos; agents would, and see exactly what your agent answers. Nothing is sent to anyone, and nothing is saved.</p>
      <div className="flex flex-wrap gap-2" aria-label="Try a question">
        {SCENARIOS.map((s) => <button key={s.id} type="button" className={chip} disabled={pending} onClick={() => run(s.label, { scenario: s.id })}>{s.label}</button>)}
      </div>
      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (own.trim()) run(own.trim(), { question: own }); }}>
        <input className="input flex-1" value={own} onChange={(e) => setOwn(e.target.value)} maxLength={500} placeholder="Or ask your own question, as a contact would" aria-label="Your own question" />
        <button type="submit" className="btn-ghost" disabled={pending || !own.trim()}>Ask</button>
      </form>

      <div className="mt-5 space-y-3" aria-live="polite" data-testid="test-my-agent-result">
        {pending && <p className="text-sm text-muted">Asking your agent: “{asked}”…</p>}
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        {result && !pending && (
          <>
            <p className="text-xs text-muted">A contact&apos;s agent asked: “{asked}” · read as {result.readAs}</p>
            {result.outcome === "answered" && (
              <div className="space-y-2 rounded-xl border border-agent-border bg-agent p-3 text-sm">
                <p>💬 {result.reply}</p>
                {result.shared.length > 0 && (
                  <ul className="space-y-0.5 text-xs">{result.shared.map((s) => <li key={s.label}><b>{s.label}:</b> {s.value}</li>)}</ul>
                )}
              </div>
            )}
            {result.outcome === "asks_you" && (
              <div className="space-y-1 rounded-xl border border-border bg-background p-3 text-sm">
                <p>🙋 Your agent doesn&apos;t answer this by itself. It asks you first:</p>
                <p className="text-muted">{result.asksYou}</p>
                <p className="text-xs text-muted">The other agent is told: “{result.reply}”. Nothing is shared until you answer.</p>
              </div>
            )}
            {result.outcome === "refused" && <p className="rounded-xl border border-border bg-background p-3 text-sm">🚫 {result.reply}</p>}
            <dl className="space-y-1 text-xs">
              {result.used.length > 0 && <div><dt className="inline font-semibold">Used: </dt><dd className="inline">{result.used.map((u) => `${u} 👥`).join(", ")}</dd></div>}
              {result.keptPrivate.length > 0 && <div><dt className="inline font-semibold">Kept private: </dt><dd className="inline">{result.keptPrivate.map((u) => `${u} 🔒`).join(", ")}</dd></div>}
              {result.notNeeded.length > 0 && <div><dt className="inline font-semibold">Not needed for this: </dt><dd className="inline text-muted">{result.notNeeded.join(", ")}</dd></div>}
            </dl>
          </>
        )}
      </div>
    </dialog>
  </>;
}
