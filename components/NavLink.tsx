"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * A tab in the top bar. The section you're in stays highlighted, clearly more than hover: hover is a
 * soft neutral tint ("you could go here"), the current one is the accent pill with bold accent text
 * ("you are here"), and screen readers hear it as the current page.
 */
export function NavLink({ href, children }: { href: string; children: ReactNode }) {
  const pathname = usePathname();
  const current = pathname === href || pathname.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={`flex items-center gap-1 rounded-full px-3 py-1 transition-colors ${current ? "bg-accent-soft font-semibold text-accent" : "hover:bg-surface"}`}
      data-testid={`nav-${href.slice(1)}`}
    >
      {children}
    </Link>
  );
}
