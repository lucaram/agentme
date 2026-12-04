/**
 * Finding what a customer means on a business's menu, in code (the safety net under the model): "chicken",
 * "tandoori chicken", "naans", "butter chiken" → the menu items it could be, best first. Names count
 * most, then categories, then descriptions; plurals and small spelling mistakes are forgiven. Pure;
 * unit-tested.
 */
export type Searchable = { title: string; category?: string | null; description?: string | null };

const STOP = new Set(
  "a an the some any please pls i id i'd im i'm want wanted would like to order get me have has had can could you we us for from with and or of in on at by my our your one two three four five six seven eight nine ten few couple bit just also too it its this that those these thing things something food dish dishes item items pickup delivery deliver delivered collect today tonight tomorrow pm am".split(" "),
);

export const normalise = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
/** "naans" → "naan", "dishes" → "dish", "curries" → "curry". */
const stem = (w: string) => (w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 4 && /(ches|shes|xes|ses)$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const words = (s: string) => normalise(s).split(" ").filter((w) => w && !/^\d/.test(w)).map(stem);
/** The words that say what they want (no "I'd like", numbers, "please"…). */
export const wanted = (phrase: string) => words(phrase).filter((w) => !STOP.has(w) && w.length > 1);

/** At most one letter out (added, missing or changed) for words of 5+ letters: "chiken" ~ "chicken". */
function close(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
const has = (pool: string[], w: string) => pool.some((p) => close(p, w) || (w.length >= 4 && p.startsWith(w)));

/**
 * The menu items a phrase could be, best first: each wanted word found in the name scores most, in the
 * category less, in the description least. An item must match every wanted word somewhere (so "lamb
 * curry" isn't any curry), unless nothing does: then items matching most of them.
 */
export function searchMenu<T extends Searchable>(phrase: string, items: T[], limit = 12): { item: T; score: number; inName: boolean }[] {
  const want = wanted(phrase);
  if (!want.length) return [];
  const scored = items.map((item) => {
    const name = words(item.title), category = words(item.category ?? ""), description = words(item.description ?? "");
    let score = 0, matched = 0, named = 0;
    for (const w of want) {
      if (has(name, w)) { score += 10; matched++; named++; } else if (has(category, w)) { score += 4; matched++; } else if (has(description, w)) { score += 2; matched++; }
    }
    // The whole phrase in the name ("tandoori chicken" in "Tandoori Chicken Methi Masala") ranks first.
    if (named === want.length && normalise(item.title).includes(want.join(" "))) score += 5;
    return { item, score, matched, inName: named === want.length };
  }).filter((s) => s.matched > 0);
  const best = Math.max(0, ...scored.map((s) => s.matched));
  const all = scored.filter((s) => s.matched === want.length);
  // Everything they said, if anything matches it all; otherwise only when most of it matches.
  const pool = all.length ? all : best >= Math.ceil(want.length / 2) && want.length > 1 ? scored.filter((s) => s.matched === best) : [];
  return pool.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title)).slice(0, limit).map(({ item, score, inName }) => ({ item, score, inName }));
}

/** How many of the words they said appear in this item (its name, category or description). */
export function relevance(phrase: string, item: Searchable): number {
  const pool = [...words(item.title), ...words(item.category ?? ""), ...words(item.description ?? "")];
  return wanted(phrase).filter((w) => has(pool, w)).length;
}

/** Meat and fish, by name (in English and common menu words), for keeping vegetarian answers honest. */
const MEAT = /\b(chicken|lamb|beef|pork|mutton|goat|duck|turkey|bacon|ham|sausage|pepperoni|salami|chorizo|keema|gosht|murgh|meat|fish|prawns?|shrimps?|salmon|tuna|cod|haddock|crab|lobster|mussels?|squid|calamari|anchov(y|ies)|seafood|steak|mince|veal|venison)\b/i;
/** "something vegetarian", "vegan options", "meat-free": a dietary request (meat and fish never fit it). */
export const askedMeatFree = (phrase: string) => /\b(vegetarian|veggie|vegan|plant[- ]based|meat[- ]free|no meat)\b/i.test(phrase);
export const hasMeat = (item: Searchable) => MEAT.test(`${item.title} ${item.description ?? ""}`);
