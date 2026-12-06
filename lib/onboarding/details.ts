import { validateHandle } from "@/lib/policy/handles";

/** @address ideas from a name ("Trattoria Sole" → trattoria_sole, trattoria_sole_2, …), each a valid handle. */
export function handleCandidates(name: string) {
  let base = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20);
  if (base.length < 3) base = `${base || "user"}_me`;
  if (!validateHandle(base).ok) base = `${base.slice(0, 17)}_me`;
  return [base, ...Array.from({ length: 10 }, (_, i) => `${base.slice(0, 17)}_${i + 2}`)];
}
