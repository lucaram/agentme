import Link from "next/link";
import { SettingsCard } from "@/components/SettingsCard";
import { LocalTime } from "@/components/LocalTime";
import { statusLabel, type OwnReport } from "@/lib/moderation/types";

/** Report statuses that are still being looked at. */
export const OPEN_REPORT = ["open", "in_review", "waiting_evidence"];

export type SafetyState = {
  /** null: active, nothing restricted. Otherwise a short description ("Temporarily restricted"). */
  restriction: string | null;
  reports: Pick<OwnReport, "id" | "title" | "status" | "outcome" | "created_at">[];
  /** There are more reports than listed here. */
  moreReports: boolean;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The Safety row's summary: "Account active · 2 reports". */
export function safetySummary(s: SafetyState): string {
  return `${s.restriction ? "Account restricted" : "Account active"} · ${s.reports.length ? `${plural(s.reports.length, "report")}${s.moreReports ? "+" : ""}` : "no reports"}`;
}

/** The account's standing word, coloured: green when active, amber when restricted, red when banned. */
function Standing({ restriction, children }: { restriction: string | null; children: React.ReactNode }) {
  const tone = !restriction ? "text-emerald-700 dark:text-emerald-400"
    : restriction === "Permanently banned" ? "text-red-600 dark:text-red-400" : "text-amber-700 dark:text-amber-400";
  return <span className={`font-semibold ${tone}`} data-testid="account-standing">{children}</span>;
}

/**
 * Safety, inside its card on the Settings page: your Account status (restrictions, decisions, appeals)
 * and the Reports you made (about messages, groups and communities). Each shows where it stands and
 * the latest items; the full pages have the details and appeals.
 */
export function SafetyCards({ state }: { state: SafetyState }) {
  const open = state.reports.filter((r) => OPEN_REPORT.includes(r.status)).length;
  return (
    <section className="space-y-2" aria-label="Safety">
      <SettingsCard id="account-status-card" name="safety" icon="🪪" title="Account status" testId="safety-account-status"
        value={state.restriction ? <Standing restriction={state.restriction}>● {state.restriction}</Standing> : <><Standing restriction={null}>● Active</Standing>, no restrictions</>}>
        <p className="text-sm">{state.restriction
          ? <><Standing restriction={state.restriction}>{state.restriction}</Standing>. You can see why, and appeal, on your Account status page.</>
          : <>Your account is <Standing restriction={null}>active</Standing>: nothing is restricted.</>}</p>
        <Link href="/account-status" className="inline-block text-sm text-accent underline" data-testid="safety-account-status-link">Open Account status ›</Link>
      </SettingsCard>
      <SettingsCard id="reports-made" name="safety" icon="📨" title="Reports you made" testId="safety-reports"
        value={state.reports.length ? `${plural(state.reports.length, "report")}${state.moreReports ? "+" : ""}${open ? ` · ${open} still open` : ""}` : "No reports"}>
        <p className="text-xs text-muted">Private reports you sent to AGENTME about messages, groups and communities.</p>
        {state.reports.length ? (
          <ul className="divide-y divide-border rounded-xl border border-border" data-testid="safety-recent-reports">
            {state.reports.slice(0, 3).map((r) => (
              <li key={r.id}>
                <Link href={`/reports/${r.id}`} className="block px-3 py-2.5 text-sm hover:bg-accent-soft">
                  <span className="block font-medium">{r.title}</span>
                  <span className="block text-xs text-muted">{statusLabel(r.status, r.outcome)} · <LocalTime iso={r.created_at} /></span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">You haven&apos;t reported anything.</p>
        )}
        {state.reports.length > 0 && <Link href="/reports" className="inline-block text-sm text-accent underline">See all your reports ›</Link>}
      </SettingsCard>
    </section>
  );
}
