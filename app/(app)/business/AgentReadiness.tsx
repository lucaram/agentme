"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Conflict } from "@/lib/business/readiness";
import { resolveConflictAction } from "./readiness-actions";

/**
 * At the top of "What your agent knows": what the cards below are for, and where your own sources
 * disagree (a decision for you). What's missing is shown on the card it belongs to.
 */
export function AgentReadiness({ conflicts }: { conflicts: Conflict[] }) {
  return (
    <div className="space-y-3 border-b border-border px-4 py-3 sm:px-5" data-testid="agent-readiness">
      <p className="text-sm text-muted">Your agent answers customers using the data available in these sections: your description, website, prices, orders and approved answers.</p>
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
