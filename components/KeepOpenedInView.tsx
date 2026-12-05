"use client";

import { useEffect } from "react";

/**
 * Cards that open one at a time (details with the same `name`): opening one closes the one before it,
 * and if that one was above and long (a whole price list), the newly opened card's top jumps out of view.
 * This brings it back, only then.
 */
export function KeepOpenedInView({ name }: { name: string }) {
  useEffect(() => {
    const onToggle = (e: Event) => {
      const card = e.target;
      if (!(card instanceof HTMLDetailsElement) || card.name !== name || !card.open) return;
      requestAnimationFrame(() => {
        if (card.getBoundingClientRect().top < 0) card.scrollIntoView({ block: "start" });
      });
    };
    // "toggle" doesn't bubble: listen while it travels down.
    document.addEventListener("toggle", onToggle, true);
    return () => document.removeEventListener("toggle", onToggle, true);
  }, [name]);
  return null;
}
