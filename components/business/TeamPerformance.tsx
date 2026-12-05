import Link from "next/link";
import type { TeamDashboardData } from "@/lib/business/team-types";
import { LocalTime } from "@/components/LocalTime";
import { SectionLink } from "@/components/SectionLink";
import { DASHBOARD_PERIODS, chartRows } from "@/lib/business/periods";

/** "2026-11-06" → "6 Nov" (as in Orders). */
const shortDay = (iso?: string) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : "");

const elapsed = (seconds: number | null) => seconds === null ? "—" : seconds < 60 ? "< 1 min" : seconds < 3600 ? `${Math.round(seconds / 60)} min` : `${(seconds / 3600).toFixed(1)} hr`;
/** One line for People & teams: "12 replies · 1 awaiting reply · median 4 min". */
export function teamSummary(data: TeamDashboardData) {
  const s = data.summary;
  return [`${s.answered} ${s.answered === 1 ? "reply" : "replies"}`, data.pending ? `${data.pending} awaiting reply` : "", s.medianSeconds !== null ? `median ${elapsed(s.medianSeconds)}` : ""].filter(Boolean).join(" · ");
}

export function TeamPerformance({ data }: { data: TeamDashboardData }) {
  const summary = data.summary; const { rows: bars, weekly } = chartRows(data.daily, data.days); const max = Math.max(1, ...bars.map((day) => day.answered + day.published));
  const href = (days: number) => `/business?days=${days}&scope=${data.scope}${data.person ? `&person=${data.person}` : ""}#customer-dashboard`;
  return <section className="space-y-4" aria-label="Team performance" data-testid="team-performance"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">People &amp; teams</h2><p className="hint">Work recorded in the last {data.days} days · UTC</p></div><nav aria-label="Team dashboard period" className="flex rounded-full border border-border p-1">{DASHBOARD_PERIODS.map((days) => <Link key={days} href={href(days)} aria-current={data.days === days ? "page" : undefined} className={`rounded-full px-3 py-1 text-sm ${data.days === days ? "bg-accent text-white dark:text-black" : "text-muted"}`}>{days} days</Link>)}</nav></div>
    {/* Short labels, and one line under each number (like the Orders tiles). Open only where there's something to do. */}
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
      <TeamTile id="assigned" label="Assigned" value={summary.assigned} note="Handed to your team" />
      <TeamTile id="replies" label="Replies" value={summary.answered} note="Sent by your team" />
      {data.pending > 0
        ? <TeamTile id="waiting" label="Waiting" value={data.pending} note="Reply in My Agent ›" href="/inbox" warn />
        : <TeamTile id="waiting" label="Waiting" value={0} note="Nothing waiting for replies" />}
      <TeamTile id="reply-time" label="Reply time" value={elapsed(summary.medianSeconds)} note={summary.medianSeconds === null ? "No replies sent yet" : "Typical, from handoff"} />
      <TeamTile id="qa-added" label="Q&A added" value={summary.published} note="Open Q&A ›" section="questions-answers" />
    </div>
    <p className="hint">Past work counts for the team at the time; open questions for the current team.</p>
    <div className="rounded-2xl border border-border p-4"><h3 className="text-sm font-semibold">Activity over time</h3>{data.daily.some((day) => day.answered || day.published) ? <><svg viewBox="0 0 700 140" className="mt-3 w-full" role="img" aria-label="Daily human replies and published Q&A contributions">{bars.map((day, index) => { const width = 660 / bars.length; const replies = day.answered / max * 100; const published = day.published / max * 100; return <g key={day.day}><title>{`${weekly ? "Week of " : ""}${shortDay(day.day)}: ${day.answered} replies, ${day.published} Q&A contributions`}</title><rect x={20 + index * width} y={110 - replies} width={Math.max(1, width - 2)} height={replies} rx="2" fill="var(--accent)" /><rect x={20 + index * width} y={110 - replies - published} width={Math.max(1, width - 2)} height={published} rx="2" fill="#60a5fa" /></g>; })}<text x="20" y="132" fill="currentColor" fontSize="10">{shortDay(bars[0]?.day)}</text><text x="680" y="132" textAnchor="end" fill="currentColor" fontSize="10">{shortDay(bars.at(-1)?.day)}</text></svg><p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted"><span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-accent" aria-hidden />Replies</span><span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#60a5fa]" aria-hidden />Q&amp;A contributions</span></p></> : <p className="hint mt-2" data-testid="team-no-activity">No team activity in this period.</p>}</div>
    <div className="overflow-x-auto rounded-2xl border border-border"><table className="w-full text-left text-sm"><caption className="p-4 text-left font-semibold">Recorded contributions</caption><thead className="bg-accent-soft/30 text-xs text-muted"><tr><th className="p-3">Person / team at the time</th><th className="p-3">Assigned</th><th className="p-3">Replies</th><th className="p-3">Q&amp;A</th><th className="p-3">Reply time</th></tr></thead><tbody className="divide-y divide-border">{data.people.map((person) => <tr key={`${person.id}-${person.supervisor_id}`}><td className="p-3"><b>{person.name}</b>{person.handle && <span className="block text-xs text-muted">@{person.handle}</span>}<span className="block text-xs text-muted">{person.supervisor_name ?? "Unattributed team"}</span></td><td className="p-3 tabular-nums">{person.assigned}</td><td className="p-3 tabular-nums">{person.answered}</td><td className="p-3 tabular-nums">{person.published}</td><td className="p-3 tabular-nums">{elapsed(person.median_seconds)}</td></tr>)}{!data.people.length && <tr><td colSpan={5} className="p-5 text-muted">No attributed activity in this view yet.</td></tr>}</tbody></table></div>
    {data.unattributed > 0 && <p className="rounded-xl bg-accent-soft/30 p-3 text-sm" data-testid="team-unattributed"><b>Unattributed: {data.unattributed}</b> older team replies have no recorded supervisor. They are included in business totals without assigning them to today’s roster.</p>}
    {data.trackingSince && <p className="hint">Team attribution started <LocalTime iso={data.trackingSince} />. Shared agent answers and customer-button clicks appear in the business-wide view.</p>}
  </section>;
}

/** One figure in People & teams: a short label, the number, one line; a link where there's something to do. */
function TeamTile({ id, label, value, note, href, section, warn = false }: { id: string; label: string; value: number | string; note: string; href?: string; section?: string; warn?: boolean }) {
  const look = `block rounded-2xl border p-4 ${warn ? "border-amber-500/40 bg-amber-500/10" : "border-border bg-accent-soft/20"}${href || section ? " transition hover:border-accent" : ""}`;
  const inner = <><p className="text-xs text-muted">{label}</p><p className="my-2 text-2xl font-semibold" data-testid={`team-metric-${id}`}>{value}</p><p className={`text-xs ${href || section ? "font-medium text-accent" : "text-muted"}`}>{note}</p></>;
  if (href) return <Link href={href} className={look} data-testid={`team-open-${id}`}>{inner}</Link>;
  if (section) return <SectionLink id={section} className={look}>{inner}</SectionLink>;
  return <div className={look}>{inner}</div>;
}
