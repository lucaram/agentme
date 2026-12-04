"use client";

import { useEffect, useState } from "react";

/**
 * Your agent at work, while it answers: typing dots in an agent bubble and a status line that moves on
 * as time passes, about what you asked ("Checking with @trattoria…"), so a wait never looks stuck.
 * Calm (no motion) for people who reduce motion.
 */
export function thinkingSteps(text: string, files = false): string[] {
  const handle = text.match(/@([a-z0-9_]{3,})/i)?.[1];
  if (files) return ["Reading your files…", "Looking through them…", "Putting it together…"];
  if (handle && /\b(order|get me|i'?d like|i want|deliver|pick ?up|collect)\b/i.test(text)) return ["Reading your order…", `Checking @${handle}'s menu…`, "Putting your order together…"];
  if (handle) return ["Reading your message…", `Checking with @${handle}…`, "Putting it together…"];
  if (/\b(weather|news|score|price|flight|hotel|energy|open|near|review)\b/i.test(text)) return ["Thinking…", "Looking it up…", "Putting the answer together…"];
  return ["Thinking…", "Working on it…", "Putting it together…"];
}

const STEP_MS = 2600;
const LONG_MS = 15_000;

export function AgentThinking({ text, files = false, note }: { text: string; files?: boolean; /** e.g. "Only you will see the answer". */ note?: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Date.now() - started), 500);
    return () => clearInterval(timer);
  }, []);
  const steps = thinkingSteps(text, files);
  const label = elapsed >= LONG_MS ? "Still working on it, nearly there…" : steps[Math.min(steps.length - 1, Math.floor(elapsed / STEP_MS))];
  return (
    <div className="flex items-center gap-2" data-testid="agent-thinking">
      <span className="inline-flex items-center gap-1 rounded-2xl border border-agent-border bg-agent px-3 py-2.5" aria-hidden>
        <span className="thinking-dot" />
        <span className="thinking-dot" style={{ animationDelay: "0.16s" }} />
        <span className="thinking-dot" style={{ animationDelay: "0.32s" }} />
      </span>
      <span className="min-w-0 text-[13px]" role="status" aria-live="polite">
        <span key={label} className="thinking-label">{label}</span>
        {note && <span className="block text-[11px] text-muted">{note}</span>}
      </span>
    </div>
  );
}
