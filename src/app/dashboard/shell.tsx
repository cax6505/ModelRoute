"use client";

import {
  Boxes,
  ChartNoAxesColumn,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  Menu,
  MoonStar,
  ReceiptText,
  Route,
  SquareTerminal,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { ModelsOverview } from "@/app/api/models/route";
import {
  Button,
  Field,
  IconButton,
  Kbd,
  Notice,
  ProviderDot,
  Sheet,
  Wordmark,
} from "@/components/design-system";
import { ThemeToggle } from "@/components/theme-toggle";
import { WorkspaceContext } from "@/components/workspace";
import { api, errorText, SIGNED_OUT, useApi, useBrowserValue } from "@/lib/client";
import { plural } from "@/lib/format";
import type { SessionState } from "@/lib/middleware/auth";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/dashboard", label: "Playground", icon: SquareTerminal },
  { href: "/dashboard/models", label: "Models", icon: Boxes },
  { href: "/dashboard/nightshift", label: "Night Shift", icon: MoonStar },
  { href: "/dashboard/history", label: "Requests", icon: ReceiptText },
  { href: "/dashboard/stats", label: "Analytics", icon: ChartNoAxesColumn },
  { href: "/dashboard/rules", label: "Routing policy", icon: Route },
  { href: "/dashboard/keys", label: "API keys", icon: KeyRound },
] as const;

export function Shell({ initial, children }: { initial: SessionState; children: ReactNode }) {
  const [session, setSession] = useState(initial);
  const refresh = useCallback(async () => {
    const latest = await api<SessionState>("/api/dashboard/session").catch(() => null);
    if (latest) setSession(latest);
  }, []);

  useEffect(() => {
    window.addEventListener(SIGNED_OUT, refresh);
    return () => window.removeEventListener(SIGNED_OUT, refresh);
  }, [refresh]);

  useEffect(() => {
    // Asking renews the sign-in, so a device in regular use stays signed in.
    void api("/api/dashboard/session").catch(() => null);
  }, []);

  if (session.authenticated) {
    return (
      <Workspace local={session.local} onSignOut={refresh}>
        {children}
      </Workspace>
    );
  }
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-16 items-center justify-between px-6">
        <Link href="/">
          <Wordmark />
        </Link>
        <ThemeToggle />
      </header>
      <main className="flex flex-1 items-center justify-center px-6 pt-6 pb-28">
        {session.problem ? (
          <div className="w-full max-w-md">
            <Notice title="The dashboard is not set up yet">{session.problem}</Notice>
          </div>
        ) : (
          <SignIn onSignedIn={() => setSession({ authenticated: true, local: false, problem: null })} />
        )}
      </main>
    </div>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/dashboard/session", { body: { key: password } });
      onSignedIn();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="rise w-full max-w-sm">
      <h1 className="text-[28px] leading-tight font-semibold">Open your dashboard</h1>
      <p className="mt-2 mb-7 text-ink-muted">Enter the password once. This device stays signed in.</p>
      {/* Lets password managers save and fill the password. */}
      <input type="text" name="username" autoComplete="username" value="ModelRoute" readOnly hidden />
      <Field label="Password" error={error}>
        {(props) => (
          <div className="relative">
            <input
              {...props}
              type={shown ? "text" : "password"}
              name="password"
              className="field h-12 pr-12 text-base"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setError(null);
              }}
              autoComplete="current-password"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              required
            />
            <button
              type="button"
              aria-label={shown ? "Hide password" : "Show password"}
              onClick={() => setShown(!shown)}
              className="absolute inset-y-1 right-1 grid w-10 place-items-center rounded-sm text-ink-faint hover:bg-sunken hover:text-ink"
            >
              {shown ? (
                <EyeOff aria-hidden="true" className="size-4" />
              ) : (
                <Eye aria-hidden="true" className="size-4" />
              )}
            </button>
          </div>
        )}
      </Field>
      <Button type="submit" size="lg" busy={busy} className="mt-4 w-full">
        Continue
      </Button>
      <details className="mt-6 text-[13px] text-ink-muted">
        <summary className="w-fit rounded-sm hover:text-ink">Forgot the password?</summary>
        <p className="mt-2 leading-relaxed">
          It is the value of{" "}
          <code className="font-mono text-xs break-all">MODELROUTE_DASHBOARD_API_KEY</code> in your
          host&apos;s settings. You can read or change it there.
        </p>
      </details>
    </form>
  );
}

function Workspace({
  local,
  onSignOut,
  children,
}: {
  local: boolean;
  onSignOut: () => Promise<void>;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const isMac = useBrowserValue(() => /mac/i.test(navigator.platform), false);
  const { data: overview, error, reload, setData } = useApi<ModelsOverview>("/api/models");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = (event.target as HTMLElement | null)?.closest?.(
        "input, textarea, select, [contenteditable]",
      );
      const index = event.code.startsWith("Digit") ? Number(event.code.slice(5)) - 1 : -1;
      if (typing || !event.altKey || event.metaKey || event.ctrlKey || !NAV[index]) return;
      event.preventDefault();
      router.push(NAV[index].href);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  const signOut = async () => {
    await api("/api/dashboard/session", { method: "DELETE" }).catch(() => null);
    await onSignOut();
  };

  const sidebar = (
    <>
      <div className="px-6 pt-6 pb-5">
        <Link href="/dashboard" onClick={() => setMenuOpen(false)}>
          <Wordmark />
        </Link>
      </div>
      <nav aria-label="Dashboard" className="flex-1 px-3">
        <ul className="space-y-0.5">
          {NAV.map((item, index) => {
            const active =
              item.href === "/dashboard" ? pathname === item.href : pathname.startsWith(item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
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
      <ProviderPanel overview={overview} onNavigate={() => setMenuOpen(false)} />
      <div className="flex items-center justify-between border-t border-line px-4 py-3">
        <span className="px-2 text-xs text-ink-faint">{local ? "Running locally" : "Signed in"}</span>
        <span className="flex">
          <ThemeToggle />
          {!local && (
            <IconButton label="Sign out" onClick={signOut}>
              <LogOut aria-hidden="true" className="size-4" />
            </IconButton>
          )}
        </span>
      </div>
    </>
  );

  return (
    <WorkspaceContext value={{ overview, error, reload, setOverview: setData }}>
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
          {overview?.storage.temporary && (
            <div className="mx-auto max-w-[1360px] px-4 pt-6 sm:px-6 lg:px-8">
              <Notice title="Your data here is temporary">
                This host clears its disk between runs. Set{" "}
                <code className="font-mono">DATABASE_URL</code> to a Postgres database to keep
                requests, keys and evidence.
              </Notice>
            </div>
          )}
          {children}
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
  overview,
  onNavigate,
}: {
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
          Add {plural(missing, "more free provider")}
        </Link>
      )}
    </div>
  );
}
