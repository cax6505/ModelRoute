"use client";

import {
  Boxes,
  ChartNoAxesColumn,
  KeyRound,
  Menu,
  MoonStar,
  ReceiptText,
  Route,
  SquareTerminal,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import type { ModelsOverview } from "@/app/api/models/route";
import {
  IconButton,
  EmptyState,
  Kbd,
  Page,
  ProviderDot,
  Sheet,
  Wordmark,
} from "@/components/design-system";
import { SnowToggle } from "@/components/snow-toggle";
import { ThemeToggle } from "@/components/theme-toggle";
import { WorkspaceContext } from "@/components/workspace";
import { useApi, useBrowserValue } from "@/lib/client";
import { plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/dashboard", label: "Playground", icon: SquareTerminal },
  { href: "/dashboard/models", label: "Models", icon: Boxes },
  { href: "/dashboard/nightshift", label: "Night Shift", icon: MoonStar },
  { href: "/dashboard/history", label: "Requests", icon: ReceiptText, ownerOnly: true },
  { href: "/dashboard/stats", label: "Analytics", icon: ChartNoAxesColumn },
  { href: "/dashboard/rules", label: "Routing policy", icon: Route },
  { href: "/dashboard/keys", label: "API keys", icon: KeyRound, ownerOnly: true },
] as const;

const VISITOR_NAV = NAV.filter((item) => !("ownerOnly" in item));

export function Shell({ owner, children }: { owner: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const nav = owner ? NAV : VISITOR_NAV;
  const refused = !owner && NAV.find((item) => "ownerOnly" in item && pathname.startsWith(item.href));
  const isMac = useBrowserValue(() => /mac/i.test(navigator.platform), false);
  const { data: overview, error, reload, setData } = useApi<ModelsOverview>("/api/models");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = (event.target as HTMLElement | null)?.closest?.(
        "input, textarea, select, [contenteditable]",
      );
      const index = event.code.startsWith("Digit") ? Number(event.code.slice(5)) - 1 : -1;
      if (typing || !event.altKey || event.metaKey || event.ctrlKey || !nav[index]) return;
      event.preventDefault();
      router.push(nav[index].href);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, nav]);

  const sidebar = (
    <>
      <div className="px-6 pt-6 pb-5">
        <Link href="/dashboard" onClick={() => setMenuOpen(false)}>
          <Wordmark />
        </Link>
      </div>
      <nav aria-label="Dashboard" className="flex-1 px-3">
        <ul className="space-y-0.5">
          {nav.map((item, index) => {
            const active =
              item.href === "/dashboard" ? pathname === item.href : pathname.startsWith(item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  // Fetch the whole page ahead of the click, even when it is not static.
                  prefetch
                  aria-current={active ? "page" : undefined}
                  onClick={() => setMenuOpen(false)}
                  className={cn(
                    "group flex h-10 items-center gap-3 rounded-sm px-3 transition-colors",
                    active
                      ? "bg-signal-soft font-medium text-ink"
                      : "text-ink-muted hover:bg-sunken hover:text-ink",
                  )}
                >
                  <item.icon
                    aria-hidden="true"
                    className={cn("size-4", active ? "text-signal-ink" : "text-ink-faint")}
                  />
                  <span className="flex-1">{item.label}</span>
                  <span
                    aria-hidden="true"
                    className="hidden opacity-0 transition-opacity group-hover:opacity-100 lg:inline"
                  >
                    <Kbd>{isMac ? `⌥${index + 1}` : `Alt ${index + 1}`}</Kbd>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <ProviderPanel owner={owner} overview={overview} onNavigate={() => setMenuOpen(false)} />
      <div className="flex items-center justify-between border-t border-line px-4 py-3">
        <span className="px-2 text-xs text-ink-faint">{owner ? "Running locally" : "Public site"}</span>
        <div className="flex items-center">
          <SnowToggle />
          <ThemeToggle />
        </div>
      </div>
    </>
  );

  return (
    <WorkspaceContext value={{ owner, overview, error, reload, setOverview: setData }}>
      <a
        href="#content"
        className="sr-only z-[60] rounded-sm bg-ink px-4 py-2 text-canvas focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <div className="lg:pl-[264px]">
        <aside className="fixed inset-y-0 left-0 hidden w-[264px] flex-col overflow-y-auto border-r border-line bg-surface lg:flex">
          {sidebar}
        </aside>
        <Sheet open={menuOpen} onClose={() => setMenuOpen(false)} title="Menu" side="left">
          {sidebar}
        </Sheet>
        <div className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-canvas/95 px-4 backdrop-blur lg:hidden">
          <Link href="/dashboard">
            <Wordmark />
          </Link>
          <IconButton label="Open menu" onClick={() => setMenuOpen(true)}>
            <Menu aria-hidden="true" className="size-5" />
          </IconButton>
        </div>
        <main id="content">
          {refused ? (
            <Page title={refused.label}>
              <EmptyState title="This page is private">
                It can only be opened on the owner&apos;s computer. Everything else here is yours to try.
              </EmptyState>
            </Page>
          ) : (
            children
          )}
        </main>
      </div>
    </WorkspaceContext>
  );
}

const STATUS = {
  ready: { text: "Ready", look: "text-ok" },
  blocked: { text: "Paused", look: "text-warn" },
  down: { text: "Failing", look: "text-bad" },
  off: { text: "No key", look: "text-ink-faint" },
};

function ProviderPanel({
  owner,
  overview,
  onNavigate,
}: {
  owner: boolean;
  overview: ModelsOverview | null;
  onNavigate: () => void;
}) {
  if (!overview) return null;
  const on = overview.providers.filter((provider) => provider.configured);
  const missing = overview.providers.length - on.length;
  return (
    <div className="px-6 py-5">
      <p className="mb-2 text-xs text-ink-faint">Providers</p>
      <ul className="space-y-2 text-[13px]">
        {on.map((provider) => (
          <li key={provider.name} className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2.5">
              <ProviderDot provider={provider.name} />
              <span className="truncate">{provider.label}</span>
            </span>
            <span className={cn("text-xs", STATUS[provider.status].look)}>
              {STATUS[provider.status].text}
            </span>
          </li>
        ))}
      </ul>
      {missing > 0 && (
        <Link
          href="/dashboard/models"
          onClick={onNavigate}
          className="mt-3 inline-block text-[13px] text-signal-ink underline-offset-2 hover:underline"
        >
          {owner ? `Add ${plural(missing, "more free provider")}` : "See every free model"}
        </Link>
      )}
    </div>
  );
}
