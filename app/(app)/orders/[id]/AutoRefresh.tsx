"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** While an order is still moving (paying, waiting, being prepared), the page checks for news every few seconds. */
export function AutoRefresh({ every = 8000 }: { every?: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, every);
    return () => clearInterval(timer);
  }, [router, every]);
  return null;
}
