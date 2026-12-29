import Link from "next/link";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/design-system";
import { buttonClass } from "@/components/design-system/button-class";
import { SnowToggle } from "@/components/snow-toggle";
import { ThemeToggle } from "@/components/theme-toggle";

export const REPO_URL = "https://github.com/cax6505/ModelRoute";

/** Header and footer for the public pages. */
export function Site({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-[1200px] items-center justify-between gap-4 px-4 py-5 sm:px-8">
        <Link href="/">
          <Wordmark />
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 sm:gap-2">
          <Link href="/observatory" className={buttonClass("ghost", "sm")}>
            Observatory
          </Link>
          <a href={REPO_URL} className={`${buttonClass("ghost", "sm")} max-sm:hidden`}>
            GitHub
          </a>
          {/* No room for it up here on a phone, so it moves to the footer. */}
          <span className="max-sm:hidden">
            <SnowToggle />
          </span>
          <ThemeToggle />
          <Link href="/dashboard" className={buttonClass("secondary", "sm")}>
            Dashboard
          </Link>
        </nav>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="mt-24 border-t border-line">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-4 py-8 text-[13px] text-ink-muted sm:px-8">
          <p>ModelRoute is open source under the MIT licence.</p>
          <a href={REPO_URL} className="underline underline-offset-2 hover:text-ink">
            Source code
          </a>
          <span className="sm:hidden">
            <SnowToggle />
          </span>
        </div>
      </footer>
    </div>
  );
}
