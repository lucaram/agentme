/**
 * A tap-to-open part of a section (e.g. the dashboard's People & teams, Customer questions, Orders): a
 * summary row with its icon, title and one line, so the gist shows without opening it. Starts closed;
 * several can be open at once.
 */
export function SubFold({ icon, title, summary, id, testId, open = false, name, flush = false, children }: {
  icon: string;
  title: string;
  summary: React.ReactNode;
  /** For links to it (#id). */
  id?: string;
  testId?: string;
  open?: boolean;
  /** Parts with the same name open one at a time. */
  name?: string;
  /** The part pads itself (a whole editor): no padding around it. */
  flush?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details id={id} name={name} open={open || undefined} className="group/sub scroll-mt-40 rounded-2xl border border-border transition-colors open:border-accent/40" data-testid={testId}>
      <summary className="flex cursor-pointer items-center gap-3 rounded-2xl px-4 py-3 transition-colors hover:bg-accent-soft group-open/sub:rounded-b-none">
        <span className="text-lg" aria-hidden>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{title}</span>
          <span className="block truncate text-xs text-muted">{summary}</span>
        </span>
        <span className="text-muted transition group-open/sub:rotate-90" aria-hidden>›</span>
      </summary>
      <div className={flush ? "border-t border-border" : "space-y-4 border-t border-border p-4"}>{children}</div>
    </details>
  );
}
