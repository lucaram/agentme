/** An @address: typed in every mention, shown in headers and links, unique (short enough not to be grabbed in bulk). */
export const HANDLE_MIN = 3;
export const HANDLE_MAX = 20;
export const HANDLE_PATTERN = /^[a-z0-9_]{3,20}$/;
/** Said before anyone types (sign-up, joining as a guest). */
export const HANDLE_RULE = `${HANDLE_MIN}–${HANDLE_MAX} characters: lowercase letters, numbers and _. It can't be changed later.`;

const RESERVED = new Set([
  "admin", "agent", "agentme", "api", "help", "login", "logout", "me", "root",
  "settings", "signup", "support", "system", "anthropic", "official",
]);

/** "@Luca " -> "luca" */
export function normalizeHandle(input: string): string {
  return input.trim().replace(/^@+/, "").toLowerCase();
}

export type HandleCheck = { ok: true; handle: string } | { ok: false; handle: string; reason: string };

export function validateHandle(input: string): HandleCheck {
  const handle = normalizeHandle(input);
  if (handle.length < HANDLE_MIN) return { ok: false, handle, reason: `At least ${HANDLE_MIN} characters.` };
  if (handle.length > HANDLE_MAX) return { ok: false, handle, reason: `At most ${HANDLE_MAX} characters.` };
  if (!HANDLE_PATTERN.test(handle)) {
    return { ok: false, handle, reason: "Use lowercase letters, numbers and underscores only." };
  }
  if (RESERVED.has(handle)) return { ok: false, handle, reason: "That address is reserved." };
  return { ok: true, handle };
}

/** Distinct @mentions in a message, normalised, in order of appearance. */
export function extractMentions(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(/(?:^|[^a-z0-9_@])@([a-z0-9_]{3,20})\b/gi)) {
    seen.add(match[1].toLowerCase());
  }
  return [...seen];
}
