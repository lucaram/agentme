/**
 * One look for every expandable card in Settings (What your agent knows, Lifestyle, Orders & payments):
 * a filled card whose row shows the icon, the title, what's saved (or "＋ Add"), who sees it, and an
 * arrow; it highlights on hover, opens in place, and the open one stands out. Cards with the same
 * `name` open one at a time.
 */
export const SETTINGS_CARD = "group scroll-mt-40 rounded-2xl border border-border bg-surface transition-shadow open:border-accent/60 open:bg-raised open:shadow-2xl open:ring-1 open:ring-black/10";
export const SETTINGS_CARD_BODY = "space-y-6 border-t border-border px-5 py-5 sm:px-6";

/** The closed row: icon, title, what's saved (or ＋ Add), who sees it, arrow. */
export function CardSummary({ icon, title, value, share, accent, addLabel = "＋ Add" }: {
  icon: string;
  title: string;
  /** What's saved ("" shows the add label; it can carry a coloured status word); leave out for no second line. */
  value?: React.ReactNode;
  share?: "👥" | "🔒" | null;
  accent?: string;
  addLabel?: string;
}) {
  return (
    <summary className="flex cursor-pointer items-center gap-3 rounded-2xl px-5 py-4 transition-colors hover:bg-accent-soft [details[open]>&]:rounded-b-none sm:px-6">
      <span className="text-xl" aria-hidden>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className={`block text-sm font-semibold ${accent ?? ""}`}>{title}</span>
        {value !== undefined && <span className={`block truncate text-xs ${value ? "text-muted" : "text-accent"}`}>{value || addLabel}</span>}
      </span>
      {share && <span title={share === "👥" ? "Shared with contacts' agents when asked" : "Only your agent"}>{share}</span>}
      {/* Its own card's state only (not a card around it): cards can sit inside a card. */}
      <span className="text-muted transition [details[open]>summary>&]:rotate-90" aria-hidden>›</span>
    </summary>
  );
}

/** A whole card: the row, and what opens under it. */
export function SettingsCard({ id, name, icon, title, value, share, addLabel, testId, open = false, children }: {
  id?: string;
  name?: string;
  icon: string;
  title: string;
  value?: React.ReactNode;
  share?: "👥" | "🔒" | null;
  addLabel?: string;
  testId?: string;
  open?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details id={id} name={name} open={open || undefined} className={SETTINGS_CARD} data-testid={testId}>
      <CardSummary icon={icon} title={title} value={value} share={share} addLabel={addLabel} />
      <div className={SETTINGS_CARD_BODY}>{children}</div>
    </details>
  );
}
