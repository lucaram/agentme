/**
 * The mock provider's reading of "find businesses" requests (tests and CI run without a model): enough of
 * the shapes people use ("cheapest margherita near me", "a hairdresser in Leith", "any café nearby with
 * wifi") to exercise the real search, deterministically.
 */
const STOP = new Set(["with", "that", "which", "open", "near", "nearby", "cheap", "cheapest", "best", "good", "some", "have", "has", "the", "and", "for", "me", "here", "around", "today", "tonight", "now"]);

export function mockFindRequest(text: string) {
  const t = text.trim();
  const place = t.match(/\b(?:in|around|close to)\s+(\p{Lu}[\p{L}'-]+(?:\s\p{Lu}[\p{L}'-]+)?)/u)?.[1] ?? "";
  const asked = t.match(/\b(?:cheapest|best|find(?: me)?|any|nearest|a|an)\s+(.+?)\s+(?:near me|nearby|near here|around here|in\s|around\s|close to)/i)?.[1] ?? "";
  const what = asked.replace(/^(a|an|the)\s+/i, "").trim();
  const terms = what.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => w.replace(/(?<=[^s])s$/, ""));
  const action = /\b(order|deliver|delivery|buy)\b/i.test(t) ? "order" : /@[a-z0-9_]+/i.test(t) ? "plan" : "compare";
  // The rest of the sentence after where ("…near me, Friday at 8 with @mark and @sara").
  const followUp = t.split(/\b(?:near me|nearby|near here|around here)\b|\bin\s+\p{Lu}[\p{L}'-]+/u).slice(1).join(" ").replace(/^[\s,.;:-]+|[\s.?!]+$/g, "");
  const ask = action === "order" ? `Cheapest ${what}` : (followUp ? t.replace(followUp, "") : t).replace(/[\s,.;:-]+$/, "");
  return { find: Boolean(what && terms.length && !/\b(weather|forecast|news)\b/i.test(t)), what, terms, place, action, followUp, ask };
}
