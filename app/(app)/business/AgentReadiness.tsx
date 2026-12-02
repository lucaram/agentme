"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { SectionLink } from "@/components/SectionLink";
import type { Conflict, ReadinessItem } from "@/lib/business/readiness";
import { resolveConflictAction } from "./readiness-actions";

/**
 * At the top of "What your agent knows": what your agent can answer customers about, what's missing
 * (one tap to where you add it), a way to test it, and where your own sources disagree.
 */
export function AgentReadiness({ items, conflicts, waiting = 0 }: { items: ReadinessItem[]; conflicts: Conflict[]; /** Customers waiting for an answer the agent didn't know (Q&A). */ waiting?: number }) {
  const done = items.filter((i) => i.done);
  const todo = items.filter((i) => !i.done);
  const go = (href: string, label: string) => (href.startsWith("#")
    ? <SectionLink id={href.slice(1)} className="rounded-full border border-accent px-2.5 py-1 text-xs text-accent hover:bg-accent-soft">＋ {label}</SectionLink>
    : <Link href={href} className="rounded-full border border-accent px-2.5 py-1 text-xs text-accent hover:bg-accent-soft">＋ {label}</Link>);
  return (
    <div className="space-y-3 border-b border-border px-4 py-3 sm:px-5" data-testid="agent-readiness">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 flex-1 text-sm">
          {done.length ? <>Your agent can answer about: <span className="text-muted">{done.map((i) => i.label).join(" · ")}</span></> : "Your agent doesn't know much about your business yet."}
        </p>
        <a href="#test-your-agent" className="shrink-0 text-xs text-accent underline" data-testid="readiness-test">Test your agent</a>
      </div>
      {(todo.length > 0 || waiting > 0) && (
        <div className="flex flex-wrap gap-2" data-testid="readiness-todo">
          {waiting > 0 && <SectionLink id="gaps" className="rounded-full border border-amber-500/60 bg-amber-500/10 px-2.5 py-1 text-xs hover:bg-amber-500/20">❓ Answer {waiting} {waiting === 1 ? "customer's question" : "customers' questions"}</SectionLink>}
          {todo.map((i) => <span key={i.key}>{go(i.href, i.todo)}</span>)}
        </div>
      )}
      {conflicts.map((c) => <ConflictCard key={c.key} conflict={c} />)}
    </div>
  );
}

function ConflictCard({ conflict }: { conflict: Conflict }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const act = (choice: "fix" | "keep") => start(async () => {
    setError(null);
    const r = await resolveConflictAction(conflict.key, choice);
    if (r.error) setError(r.error);
    router.refresh();
  });
  const website = conflict.kind.endsWith("_website");
  return (
    <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="group" aria-label={conflict.title} data-testid="conflict">
      <p className="font-medium">⚠️ {conflict.title}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted">{website ? "Yours" : "Opening hours"}</dt><dd>{conflict.yours}</dd>
        <dt className="text-muted">{website ? "Website" : "Orders"}</dt><dd>{conflict.other}</dd>
      </dl>
      <p className="text-xs text-muted">{website ? "Your agent uses yours. Customers reading your website see the other, so one of them may need updating." : "Customers could be offered times when you're closed."}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary px-3 py-1 text-xs" disabled={pending} onClick={() => act("fix")}>{conflict.fix}</button>
        <button type="button" className="btn-ghost px-3 py-1 text-xs" disabled={pending} onClick={() => act("keep")}>{website ? "Keep mine" : "That's right"}</button>
      </div>
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
    </div>
  );
}
