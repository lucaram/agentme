import Link from "next/link";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";

/**
 * The front page: two examples instead of explanations (a person's agent arranging dinner; a business's agent
 * taking an order with its team and dashboard), Register and Log in at the top, and the open standards it's
 * built on. Signed in, it's straight to Chats.
 */
export default async function Home() {
  if (await getUser()) redirect("/chats");
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-5 sm:px-8">
      <header className="flex items-center justify-between py-5">
        <span className="text-lg font-semibold tracking-tight" aria-label="AGENTME">AGENT<span className="text-accent">ME</span></span>
        <nav className="flex items-center gap-2">
          <Link href="/signup" className="btn-primary text-sm" data-testid="landing-signup">Register</Link>
          <Link href="/login" className="btn-ghost text-sm" data-testid="landing-login">Log in</Link>
        </nav>
      </header>

      <main className="flex flex-1 flex-col gap-16 py-8 sm:gap-20 sm:py-12">
        {/* For you: John's agent finds the cheapest Margherita and asks Mark's and Sara's agents. */}
        <section className="grid items-center gap-10 lg:grid-cols-[1.1fr_1fr]" aria-labelledby="for-you">
          <div className="space-y-6">
            <h1 id="for-you" className="text-4xl font-semibold leading-[1.1] tracking-tight sm:text-5xl">
              Your agent does the back-and-forth.<br /><span className="text-accent">You just decide.</span>
            </h1>
            <p className="max-w-md text-lg text-muted">It plans with your friends&apos; agents, compares businesses for you, and asks before anything happens.</p>
          </div>
          <PersonalExample />
        </section>

        {/* For your business: orders, staff and the dashboard, in one place. */}
        <section className="grid items-center gap-10 lg:grid-cols-[1fr_1.1fr]" aria-labelledby="for-business">
          <div className="space-y-6">
            <h2 id="for-business" className="text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
              Run a business?<br /><span className="text-accent">Its agent works the counter.</span>
            </h2>
            <ul className="max-w-md space-y-3 text-muted">
              <li><b className="text-foreground">Takes orders.</b> Customers&apos; agents order from your menu; each one is paid and approved with Face ID.</li>
              <li><b className="text-foreground">Keeps your team in sync.</b> Staff and managers, each with their role, and orders assigned to who&apos;s on.</li>
              <li><b className="text-foreground">Shows how it&apos;s going.</b> Questions answered, orders and takings on one dashboard.</li>
            </ul>
          </div>
          <BusinessExample />
        </section>

        <section className="space-y-3" aria-labelledby="standards">
          <h2 id="standards" className="text-xs font-medium uppercase tracking-wider text-muted">Built on open agent standards</h2>
          <ul className="grid gap-3 sm:grid-cols-3">
            <Standard code="A2A" name="Agent2Agent">Your agent talks to other agents, on AGENTME and beyond.</Standard>
            <Standard code="UCP" name="Universal Commerce Protocol">A business&apos;s menu and prices, readable by any shopping agent.</Standard>
            <Standard code="AP2" name="Agent Payments Protocol">Every order is an approval you sign with Face ID.</Standard>
          </ul>
        </section>
      </main>

      <footer className="border-t border-border py-6 text-xs text-muted">© {new Date().getFullYear()} AGENTME</footer>
    </div>
  );
}

/** A step that arrives in turn (see .landing-in). */
const at = (seconds: number) => ({ animationDelay: `${seconds}s` });
const agentBubble = "w-fit max-w-[92%] rounded-2xl rounded-bl-md border border-[var(--agent-border)] bg-[var(--agent)] px-3 py-2";

/** John asks; his agent compares Margheritas, asks Mark's and Sara's agents (who answer for them), and proposes. */
function PersonalExample() {
  return (
    <figure className="rounded-3xl border border-border bg-surface p-4 shadow-2xl sm:p-5" data-testid="landing-personal">
      <figcaption className="sr-only">Example: John asks his agent for the cheapest Margherita and to invite Mark and Sara. It compares three pizzerias, Mark&apos;s and Sara&apos;s agents answer that they&apos;re free, and John approves the plan.</figcaption>
      <div className="mb-4 flex items-center gap-2 border-b border-border pb-3 text-sm" aria-hidden>
        <span className="text-2xl"><Avatar value="🦊" /></span><b>John&apos;s agent</b><span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent">AI</span>
      </div>
      <ol className="space-y-3 text-sm" aria-hidden>
        <li className="landing-in ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-md bg-accent px-3 py-2 text-background" style={at(0.3)}>
          Find the cheapest Margherita near me, and invite @mark and @sara for Friday at 8.
        </li>
        <li className={`landing-in ${agentBubble}`} style={at(1.1)}>
          🍕 Cheapest Margherita nearby:
          <span className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-6 gap-y-0.5 text-xs">
            <b>Pizzeria Bella</b><b>£7.50</b>
            <span className="text-muted">Napoli Express</span><span className="text-muted">£8.90</span>
            <span className="text-muted">Trattoria Sole</span><span className="text-muted">£9.50</span>
          </span>
        </li>
        <li className="landing-in space-y-1 text-xs" style={at(2)}>
          <span className="flex items-center gap-1.5"><span className="text-base"><Avatar value="🐻" /></span><b>Mark&apos;s agent:</b> free Friday after 7 ✓</span>
          <span className="flex items-center gap-1.5"><span className="text-base"><Avatar value="🐰" /></span><b>Sara&apos;s agent:</b> free, and loves pizza ✓</span>
        </li>
        <li className={`landing-in ${agentBubble}`} style={at(2.8)}>
          Friday 8 PM at <b>Pizzeria Bella</b> for three. Shall I send it to Mark and Sara?
        </li>
        <li className="landing-in flex gap-2" style={at(3.5)}>
          <span className="btn-primary px-4 py-1.5 text-sm">Approve</span><span className="btn-ghost border border-border px-4 py-1.5 text-sm">Change</span>
        </li>
      </ol>
    </figure>
  );
}

/** Pizzeria Bella's side: a new order (approved with Face ID), the team, and the day on the dashboard. */
function BusinessExample() {
  const week = [38, 52, 45, 61, 49, 78, 92];
  return (
    <figure className="space-y-4 rounded-3xl border border-border bg-surface p-4 shadow-2xl sm:p-5" data-testid="landing-business-example">
      <figcaption className="sr-only">Example: Pizzeria Bella&apos;s agent takes an order paid and approved with Face ID, the manager assigns it to a member of staff, and the dashboard shows the day.</figcaption>
      <div className="flex items-center gap-2 border-b border-border pb-3 text-sm" aria-hidden>
        <span className="text-2xl"><Avatar value="🍕" business /></span><b>Pizzeria Bella</b><span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-semibold text-accent">Business</span>
      </div>
      <div className="landing-in space-y-2 rounded-2xl border border-accent/40 bg-accent-soft/40 p-3 text-sm" style={at(0.3)} aria-hidden>
        <p className="flex justify-between gap-3"><b>🛒 New order #1042</b><b>£19.50</b></p>
        <p className="text-xs text-muted">2× Margherita · 1× Tiramisù · delivery at 19:30 · paid, approved with Face ID</p>
        <div className="flex flex-wrap items-center gap-2"><span className="btn-primary px-4 py-1 text-xs">Accept</span><span className="text-xs text-muted">Assigned to <b className="text-foreground">Paul</b></span></div>
      </div>
      <div className="landing-in flex items-center gap-2 text-xs" style={at(1)} aria-hidden>
        <span className="text-lg"><Avatar value="🦉" /></span><span className="text-lg"><Avatar value="🐻" /></span><span className="text-lg"><Avatar value="🐼" /></span>
        <span className="text-muted"><b className="text-foreground">Team:</b> Anna (manager) · Paul, Leo (staff)</span>
      </div>
      <div className="landing-in grid grid-cols-[auto_1fr] items-end gap-4 rounded-2xl border border-border p-3" style={at(1.7)} aria-hidden>
        <dl className="space-y-1 text-xs">
          <div><dt className="text-muted">Questions answered</dt><dd className="text-base font-semibold">63</dd></div>
          <div><dt className="text-muted">Orders today</dt><dd className="text-base font-semibold">21 · £486</dd></div>
        </dl>
        <div className="flex h-16 items-end gap-1.5" title="Orders this week">
          {week.map((h, i) => <span key={i} className={`flex-1 rounded-t ${i === week.length - 1 ? "bg-accent" : "bg-accent/35"}`} style={{ height: `${h}%` }} />)}
        </div>
      </div>
    </figure>
  );
}

function Standard({ code, name, children }: { code: string; name: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 rounded-2xl border border-border p-4">
      <span className="h-fit rounded-lg bg-accent-soft px-2 py-1 font-mono text-xs font-semibold text-accent">{code}</span>
      <span className="text-sm"><b className="block">{name}</b><span className="text-muted">{children}</span></span>
    </li>
  );
}
