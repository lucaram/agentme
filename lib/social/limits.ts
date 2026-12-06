/** Name limits shared by forms and the server (long names get cut off in lists, chats and the header). */
export const MAX_GROUP_NAME = 40;
/** A person's or a business's name: one rule for both, with room for longer business names ("Bella Italia Restaurant & Pizzeria"). */
export const MAX_NAME = 40;
export const MIN_NAME = 2;

/** Optional sign-up details: the same limits as where they're edited later (About you; Business → Questions & answers). */
/** My Business → What your agent knows: About (shown in full on the public page), opening hours and address. */
export const BUSINESS_LIMITS = { about: 500, hours: 100, address: 100 } as const;
