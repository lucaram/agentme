"use client";

import { useState } from "react";
import type { QuestionSummary } from "@/lib/business/dashboard";
import { revealSection } from "@/lib/client/sections";

/** Questions & Answers listens for this: open its "Add" form with the question filled in. */
export const ADD_ANSWER_EVENT = "agentme:add-answer";

/**
 * "@trattoria Are you open on Mondays?" → "Are you open on Mondays?"; a mention inside a sentence becomes
 * the business's name ("Does Trattoria Sole sell…"). Grouping already ignores mentions; this is only how it reads.
 */
export function withoutOwnHandle(question: string, handle: string, name: string): string {
  const mention = new RegExp(`@${handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi");
  return question.replace(/^["“'\s]+/, "").replace(new RegExp(`^${mention.source}[\\s,:]*`, "i"), "").replace(mention, name).trim() || question;
}

/**
 * Customer questions in the dashboard: what customers ask most (scrolls when long), with "＋ Add an answer"
 * on questions your agent didn't always answer, and the numbers that help your agent answer more:
 * Approved answers (opens Questions & Answers) and Missed questions (shows just those).
 */
export function CustomerQuestions({ questions, unlabelled, approvedAnswers, totals, business }: {
  questions: QuestionSummary[]; unlabelled: number; approvedAnswers: number;
  totals: { unanswered: number; closed: number; redirected: number };
  business: { handle: string; name: string };
}) {
  const [onlyMissed, setOnlyMissed] = useState(false);
  const shown = onlyMissed ? questions.filter((q) => q.unresolved > 0) : questions;
  const top = Math.max(1, ...questions.map((q) => q.asked));
  const addAnswer = (question: string) => {
    revealSection("questions-answers");
    window.dispatchEvent(new CustomEvent(ADD_ANSWER_EVENT, { detail: { q: question } }));
  };
  const box = "grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 rounded-xl bg-accent-soft/30 px-4 py-3 text-left";

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="rounded-2xl border border-border p-4" aria-label="What customers ask most">
        <h3 className="font-semibold">What customers ask most</h3>
        <p className="hint mb-3">{onlyMissed ? "Only questions nobody answered." : "Repeated wording is grouped, ignoring mentions, punctuation and capitalisation."}</p>
        {shown.length ? (
          <ol className={`space-y-4 ${questions.length > 5 ? "max-h-[60dvh] overflow-y-auto overscroll-contain pr-2" : ""}`} data-testid="top-questions">
            {shown.map((q) => {
              const text = withoutOwnHandle(q.question, business.handle, business.name);
              return (
                <li key={q.question} data-testid="top-question">
                  <div className="flex gap-3 text-sm"><span className="text-muted">{questions.indexOf(q) + 1}</span><span className="min-w-0 flex-1 break-words">{text}</span><b>{q.asked}</b></div>
                  <div className="my-2 h-1.5 overflow-hidden rounded-full bg-accent-soft"><div className="h-full rounded-full bg-accent" style={{ width: `${q.asked / top * 100}%` }} /></div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted">{q.automatic} agent answered · {q.needed_team} reached your team{q.unresolved ? ` · ${q.unresolved} missed` : ""}</p>
                    {/* Not always answered by your agent: an approved answer lets it answer next time. */}
                    {q.automatic < q.asked && (
                      <button type="button" className="text-xs font-medium text-accent hover:underline" onClick={() => addAnswer(text)} data-testid="add-answer">＋ Add an answer</button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : <p className="hint">{onlyMissed ? "No missed questions in this period." : "Recurring questions will appear as customers ask them."}</p>}
        {unlabelled > 0 && <p className="hint mt-3">{unlabelled} recorded requests have no saved question text and are included only in the totals.</p>}
      </section>
      <section className="flex flex-col self-start rounded-2xl border border-border p-4" aria-label="Knowledge opportunities">
        <h3 className="font-semibold">Help your agent answer more</h3>
        <p className="hint mt-1">Answers you approve, your agent gives by itself.</p>
        <div className="mt-4 grid gap-2" data-testid="question-outcomes">
          <button type="button" className={`${box} hover:bg-accent-soft`} onClick={() => revealSection("questions-answers")} data-testid="open-approved">
            <span className="whitespace-nowrap text-xs font-semibold">Approved answers <span className="text-accent">›</span></span><span className="text-2xl font-semibold">{approvedAnswers}</span>
            <span className="col-span-2 text-xs text-muted">Open Questions &amp; Answers</span>
          </button>
          <button type="button" aria-pressed={onlyMissed} disabled={!totals.unanswered && !onlyMissed} onClick={() => setOnlyMissed((v) => !v)} data-testid="filter-missed"
            className={`${box} ${onlyMissed ? "ring-1 ring-accent" : ""} enabled:hover:bg-accent-soft`}>
            <span className="whitespace-nowrap text-xs font-semibold">Missed questions{totals.unanswered > 0 && <span className="text-accent"> {onlyMissed ? "✓" : "›"}</span>}</span><span className="text-2xl font-semibold" data-testid="outcome-missed">{totals.unanswered}</span>
            <span className="col-span-2 text-xs text-muted">{onlyMissed ? "Showing only these. Tap again for all." : "No answer from your agent or team."}</span>
          </button>
          <div className={box}><span className="whitespace-nowrap text-xs font-semibold">Closed questions</span><span className="text-2xl font-semibold" data-testid="outcome-closed">{totals.closed}</span><span className="col-span-2 text-xs text-muted">Declined, refused or cancelled.</span></div>
          <div className={box}><span className="whitespace-nowrap text-xs font-semibold">Redirected</span><span className="text-2xl font-semibold" data-testid="outcome-redirected">{totals.redirected}</span><span className="col-span-2 text-xs text-muted">Directed elsewhere or asked to clarify.</span></div>
        </div>
      </section>
    </div>
  );
}
