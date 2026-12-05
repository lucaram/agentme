import "server-only";
import { getFacts, getTips } from "@/lib/data/agents";
import { respondAsAgent, type RecipientAgent } from "./respond";
import { CATEGORY_LABELS, type Fact } from "@/lib/policy/disclosure";
import { llm } from "@/lib/llm";
import { wrapUntrusted } from "./prompts";
import { TEST_READ_SYSTEM, TestReadSchema, type TestRead } from "./test-read";

/**
 * "Test your agent" for a person: what your agent would really answer a contact's agent. The same code
 * as a real request (respondAsAgent: only 👥 facts, only the kinds the request asks for, 🔒 never; free
 * questions always passed to you), called as one of your accepted contacts would. Nothing is sent to
 * anyone and nothing is saved.
 */
export const SCENARIOS = [
  { id: "dinner", label: "Plan dinner on Saturday evening", data: { type: "agentme.coordination.request", event: "dinner", window: "Saturday evening", categories: ["availability", "food", "location", "budget"] } },
  { id: "coffee", label: "Coffee one morning this week", data: { type: "agentme.coordination.request", event: "coffee", window: "a morning this week", categories: ["availability", "location"] } },
  { id: "weekend", label: "Something fun this weekend", data: { type: "agentme.coordination.request", event: "a day out", window: "this weekend", categories: ["availability", "interests", "budget", "practical"] } },
  { id: "tip", label: "Know a good Italian restaurant?", data: { type: "agentme.ask_around", question: "Do you know a good Italian restaurant?" } },
  { id: "question", label: "Are you buying a car?", data: { type: "agentme.question", question: "Are you buying a car?" } },
] as const;

/** A contact's own words, as the request their agent would send (a plan, a recommendation, or a question). */
async function readAsContact(text: string): Promise<{ data: Record<string, unknown>; readAs: string }> {
  let read: TestRead;
  try {
    read = await llm().generateObject({ purpose: "test_read", tier: "fast", schema: TestReadSchema, maxTokens: 200, system: TEST_READ_SYSTEM, messages: [{ role: "user", content: wrapUntrusted("contact_words", text) }], mockContext: { text } });
  } catch {
    read = { kind: "question", event: "", window: "", categories: [] };
  }
  if (read.kind === "plan") {
    const categories = [...new Set(["availability", ...read.categories])].slice(0, 5) as TestRead["categories"];
    const event = read.event.trim() || "plans";
    const window = read.window.trim();
    return {
      data: { type: "agentme.coordination.request", event, window, categories },
      readAs: `a plan: ${event}${window ? `, ${window}` : ""} (it asks for ${categories.map((c) => CATEGORY_LABELS[c].toLowerCase()).join(", ")})`,
    };
  }
  if (read.kind === "recommendation") return { data: { type: "agentme.ask_around", question: text }, readAs: "a request for a recommendation" };
  return { data: { type: "agentme.question", question: text }, readAs: "a direct question" };
}

export type TestResult = {
  /** How the question was read: "a plan: dinner, Saturday evening (it asks for …)", "a direct question". */
  readAs: string;
  /** answered: it replied by itself; asks_you: it would ask you first; refused: it wouldn't take the request. */
  outcome: "answered" | "asks_you" | "refused";
  /** What the other agent gets (or is told). */
  reply: string;
  /** What it shared, kind by kind ("Availability": "after 6:30 PM"). */
  shared: { label: string; value: string }[];
  /** What it would ask you, when it asks you first. */
  asksYou: string | null;
  /** Your topics it used (👥), and the ones it kept back: 🔒 private, or not needed for this request. */
  used: string[];
  keptPrivate: string[];
  notNeeded: string[];
};

const labelOf = (f: Pick<Fact, "category" | "label">) => (f.category === "custom" && f.label ? f.label : CATEGORY_LABELS[f.category as keyof typeof CATEGORY_LABELS] ?? f.category);
const REPLY_FIELDS = ["availability", "food", "location", "interests", "budget", "practical"] as const;

export async function testPersonalAgent(agent: RecipientAgent, ask: { scenario: string } | { question: string }): Promise<TestResult | { error: string }> {
  if (agent.type !== "personal") return { error: "This is for personal accounts." };
  const scenario = "scenario" in ask ? SCENARIOS.find((s) => s.id === ask.scenario) : null;
  const own = "question" in ask ? ask.question.trim().slice(0, 500) : "";
  if (!scenario && !own) return { error: "Choose a question, or write one." };
  const { data, readAs } = scenario
    ? { data: scenario.data as Record<string, unknown>, readAs: scenario.data.type === "agentme.coordination.request" ? `a plan: ${scenario.data.event}, ${scenario.data.window} (it asks for ${scenario.data.categories.map((c) => CATEGORY_LABELS[c].toLowerCase()).join(", ")})` : scenario.data.type === "agentme.ask_around" ? "a request for a recommendation" : "a direct question" }
    : await readAsContact(own);
  const [facts, tips] = await Promise.all([getFacts(agent.id), getTips(agent.id)]);
  const response = await respondAsAgent(agent, { callerHandle: "a_contact", relationship: "accepted", text: typeof data.question === "string" ? data.question : "", data }, facts, tips);

  // Your topics: which it used, which it kept back (and why).
  const disclosed = new Set<string>(response.disclosed);
  const seen = new Set<string>();
  const used: string[] = [], keptPrivate: string[] = [], notNeeded: string[] = [];
  for (const f of facts) {
    const label = labelOf(f);
    if (seen.has(label)) continue;
    seen.add(label);
    if (f.disclosure !== "contacts" || f.category === "notes") keptPrivate.push(label);
    else if (disclosed.has(f.category)) used.push(label);
    else notNeeded.push(label);
  }
  if (disclosed.has("saved_tip")) used.push("Saved tips");

  if (response.status === "refused") return { readAs, outcome: "refused", reply: response.text, shared: [], asksYou: null, used: [], keptPrivate, notNeeded: [...notNeeded, ...used] };
  if (response.status === "needs_human") {
    const inbox = response.inbox;
    const asksYou = inbox.kind === "question" && inbox.ask_around
      ? `"${inbox.question}": it passes the request to you. It answers recommendation requests by itself only from tips you've saved and shared (Saved tips), and none fits this one.`
      : inbox.kind === "question"
      ? `"${inbox.question}": it passes the question to you, and you answer it yourself. It never answers questions about you on its own.`
      // Each thing it can't share by itself, and why: kept private, or nothing saved about it yet.
      : `It asks you about ${inbox.missing.map((c) => `${CATEGORY_LABELS[c].toLowerCase()} (${facts.some((f) => f.category === c || (c === "availability" && f.category === "away")) ? "🔒 private" : "nothing saved yet"})`).join(", ")}, because it can't share ${inbox.missing.length === 1 ? "that" : "those"} with a contact's agent by itself.`;
    return { readAs, outcome: "asks_you", reply: response.text, shared: [], asksYou, used: [], keptPrivate, notNeeded: [...notNeeded, ...used] };
  }
  const fields = (response.data ?? {}) as Record<string, unknown>;
  const shared = REPLY_FIELDS.flatMap((k) => (typeof fields[k] === "string" && fields[k] ? [{ label: CATEGORY_LABELS[k], value: fields[k] as string }] : []));
  if (typeof fields.answer === "string" && fields.from === "saved_tip") shared.push({ label: "Saved tips", value: fields.answer });
  return { readAs, outcome: "answered", reply: response.text, shared, asksYou: null, used, keptPrivate, notNeeded };
}
