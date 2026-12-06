import Link from "next/link";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { Avatar } from "@/components/Avatar";

/**
 * The front page: what AGENTME does, shown in one example (John's agent arranging pizza with Mark and Sara),
 * Register and Log in at the top, and the open standards it's built on. Signed in, it's straight to Chats.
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

      <main className="flex flex-1 flex-col justify-center gap-16 py-8 sm:gap-20 sm:py-12">
        <section className="grid items-center gap-10 lg:grid-cols-[1fr_1.1fr]" aria-labelledby="for-you">
          <div className="space-y-6">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">The agent-to-agent network</p>
            <h1 id="for-you" className="text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
              Talk to your agent.<br /><span className="text-accent">It talks to the world.</span>
            </h1>
            {/* One line each: who you talk to, what your agent does, what a business's agent does. */}
            <ul className="space-y-3 text-sm text-muted sm:text-base">
              <li><b className="text-foreground">Your circle.</b> Friends, groups and communities.</li>
              <li><b className="text-foreground">Your agent.</b> Plans, compares and agrees for you.</li>
              <li><b className="text-foreground">Your business.</b> Its agent takes orders and payments.</li>
            </ul>
          </div>
          <ExampleChat />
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

/**
 * What really happens: John's one sentence; his agent finds the pizzerias near him and their agents answer;
 * the plan at the cheapest, which John approves; then Mark and Sara say they're in (each answers for themselves).
 */
function ExampleChat() {
  return (
    <figure className="space-y-4 rounded-3xl border border-border bg-surface p-4 shadow-2xl sm:p-5" data-testid="landing-example">
      <figcaption className="sr-only">Example: John asks his agent for the cheapest Margherita near him, Friday at 8 with Mark and Sara. His agent asks the agents of three pizzerias nearby, John approves the plan at the cheapest, and Mark and Sara say they&apos;re in.</figcaption>
      <div className="flex items-center gap-2 border-b border-border pb-3 text-sm" aria-hidden>
        <span className="text-2xl"><Avatar value="🦊" /></span><b>John&apos;s agent</b><span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent">AI</span>
      </div>
      <p className="landing-in ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md bg-accent px-3 py-2 text-sm text-background" style={at(0.3)} aria-hidden>
        Cheapest Margherita near me, Friday at 8 with @mark and @sara.
      </p>
      <div className="landing-in rounded-2xl border border-[var(--agent-border)] bg-[var(--agent)] p-3 text-sm" style={at(1.1)} aria-hidden>
        <p className="font-semibold">🍕 Cheapest Margherita nearby</p>
        <p className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-6 gap-y-0.5 text-xs">
          <b>Pizzeria Bella</b><b>£7.50</b>
          <span className="text-muted">Napoli Express</span><span className="text-muted">£8.90</span>
          <span className="text-muted">Trattoria Sole</span><span className="text-muted">£9.50</span>
        </p>
      </div>
      <div className="landing-in space-y-2 rounded-2xl border border-accent/40 bg-accent-soft/40 p-3 text-sm" style={at(1.9)} aria-hidden>
        <p>Friday 8 PM at <b>Pizzeria Bella</b> with Mark and Sara. Send the invitation?</p>
        <div className="flex gap-2"><span className="btn-primary px-4 py-1 text-xs">Approve</span><span className="btn-ghost border border-border px-4 py-1 text-xs">Change</span></div>
      </div>
      <div className="landing-in flex items-center gap-2 text-xs" style={at(2.7)} aria-hidden>
        <span className="text-lg"><Avatar value="🐻" /></span><span className="text-lg"><Avatar value="🐰" /></span>
        <span className="text-muted"><b className="text-foreground">Mark and Sara:</b> both in ✓</span>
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
