"use client";

import { useEffect, useState } from "react";
import type { Hours } from "@/lib/ordering/catalog";
import { HoursEditor, WEEKDAYS_9_TO_5 } from "@/components/business/HoursEditor";
import { readHoursAction } from "./actions";

/**
 * "Opening hours" in About: day by day, entered once and used everywhere (your agent's answers, your
 * public page, pickup and delivery). Hours written in words before are read into days for you to check.
 */
export function OpeningHoursField({ initial, note: initialNote, written, suggested }: {
  /** Saved day-by-day hours (null until the owner confirms some). */
  initial: Hours | null;
  note: string;
  /** Hours as they were written in words (by the owner, or from their website). */
  written: string;
  /** Those words, already read into days (null if they couldn't be read here). */
  suggested: Hours | null;
}) {
  // No hours at all yet (saved, or written in words): start from weekdays 9am–5pm, saved with the form.
  const startsFromDefault = !initial && !suggested && !written.trim();
  const [hours, setHours] = useState<Hours>(initial ?? suggested ?? (startsFromDefault ? WEEKDAYS_9_TO_5 : {}));
  const [note, setNote] = useState(initialNote);
  const [reading, setReading] = useState(!initial && !suggested && Boolean(written.trim()));
  const [read, setRead] = useState<"read" | "unread" | null>(!initial && suggested ? "read" : null);

  // Words the plain reader couldn't follow: the model reads them once, for the owner to check.
  useEffect(() => {
    if (!reading) return;
    let live = true;
    readHoursAction(written).then((r) => {
      if (!live) return;
      setReading(false);
      if (r.hours) { setHours(r.hours); setNote((n) => n || r.note || ""); setRead("read"); }
      else setRead("unread");
    });
    return () => { live = false; };
  }, [reading, written]);

  return (
    <div className="space-y-2" data-testid="opening-hours">
      <p className="label">Opening hours</p>
      {reading && <p className="hint" role="status">Reading your opening hours…</p>}
      {read === "read" && <p className="rounded-xl bg-accent-soft px-3 py-2 text-sm" role="status" data-testid="hours-read">We&apos;ve set these from “{written}”. Check them, then Save.</p>}
      {startsFromDefault && <p className="rounded-xl bg-accent-soft px-3 py-2 text-sm" role="status" data-testid="hours-default">To start, we&apos;ve filled in weekdays 9am–5pm. Change them if needed, then Save.</p>}
      {read === "unread" && <p className="rounded-xl bg-accent-soft px-3 py-2 text-sm" role="status">You wrote “{written}”. Please set your hours day by day below.</p>}
      <HoursEditor hours={hours} onChange={setHours} testId="opening-day" disabled={reading} presets />
      <label className="block text-sm">
        <span className="label">Anything else about your hours <span className="font-normal text-muted">(optional)</span></span>
        <input className="input" name="hours_note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={100} placeholder="e.g. Kitchen closes 30 minutes earlier" />
      </label>
      <p className="hint">Your agent answers customers from these, your public page shows them, and pickup and delivery follow them unless you set different times in Orders.</p>
      <input type="hidden" name="opening_hours" value={JSON.stringify(hours)} />
      {/* Hours read from words count as confirmed when you save. */}
      {(read === "read" || initial) && <input type="hidden" name="opening_hours_confirmed" value="1" />}
      <input type="hidden" name="opening_hours_was" value={JSON.stringify(initial ?? suggested ?? {})} />
      <input type="hidden" name="hours_note_was" value={initialNote} />
    </div>
  );
}
