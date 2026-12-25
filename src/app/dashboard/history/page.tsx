"use client";

import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Button,
  Card,
  Chip,
  EmptyState,
  LoadError,
  LoadingCards,
  Notice,
  Page,
  ProviderDot,
  Sheet,
  td,
  th,
} from "@/components/design-system";
import { Markdown } from "@/components/markdown";
import { useWorkspace } from "@/components/workspace";
import { api, errorText, useApi } from "@/lib/client";
import { TASK_TYPES } from "@/lib/core/types";
import { clock, count, duration, PRIORITY_LABELS, taskLabel } from "@/lib/format";
import type { RequestRecord } from "@/lib/store";
import { cn } from "@/lib/utils";

interface History {
  requests: RequestRecord[];
  nextBefore: number | null;
}

const RESULTS = {
  success: { tone: "ok", text: "Answered" },
  fallback: { tone: "warn", text: "Answered by a backup" },
  error: { tone: "bad", text: "Failed" },
} as const;

/** Stopping an answer is a choice, not a failure. */
const isStopped = (request: RequestRecord) => /cancelled/i.test(request.error ?? "");
const resultOf = (request: RequestRecord) =>
  isStopped(request) ? { tone: "neutral" as const, text: "Stopped" } : RESULTS[request.status];

export default function RequestsPage() {
  const { overview } = useWorkspace();
  const [filters, setFilters] = useState({ provider: "", task: "", status: "", q: "" });
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(filters.q.trim()), 300);
    return () => clearTimeout(timer);
  }, [filters.q]);

  const search = new URLSearchParams(
    Object.entries({ ...filters, q: query }).filter(([, value]) => value),
  ).toString();
  const filtered = Boolean(search);
  const path = `/api/history${search ? `?${search}` : ""}`;
  const { data, error, reload, stale } = useApi<History>(path);

  const select = (name: "provider" | "task" | "status", label: string, options: [string, string][]) => (
    <select
      aria-label={label}
      value={filters[name]}
      onChange={(event) => setFilters({ ...filters, [name]: event.target.value })}
      className="field h-10 w-auto min-w-[8.5rem] flex-1 py-0 sm:flex-none"
    >
      <option value="">{label}</option>
      {options.map(([value, text]) => (
        <option key={value} value={value}>
          {text}
        </option>
      ))}
    </select>
  );

  return (
    <Page title="Requests" description="Every routed request, the decision behind it, and what was checked.">
      <div className="space-y-5">
        <div className="flex flex-wrap gap-3">
          <div className="relative basis-full sm:max-w-sm sm:flex-1 sm:basis-64">
            <Search aria-hidden="true" className="absolute top-3 left-3 size-4 text-ink-faint" />
            <input
              type="search"
              aria-label="Search by model or request ID"
              placeholder="Model or request ID"
              value={filters.q}
              onChange={(event) => setFilters({ ...filters, q: event.target.value })}
              className="field h-10 pl-9"
            />
          </div>
          {select("provider", "All providers", (overview?.providers ?? []).map((item) => [item.name, item.label]))}
          {select("task", "All tasks", TASK_TYPES.map((task) => [task, taskLabel(task)]))}
          {select("status", "All results", Object.entries(RESULTS).map(([value, { text }]) => [value, text]))}
        </div>
        {error && <LoadError message={error} retry={reload} />}
        {!data && !error && <LoadingCards count={2} />}
        {data &&
          (data.requests.length ? (
            // Remounting per search drops extra pages that belong to the old one.
            <Results key={path} first={data} path={path} dimmed={stale} />
          ) : (
            <Card>
              <EmptyState title={filtered ? "No matching requests" : "No requests yet"}>
                {filtered
                  ? "Try a wider search or clear a filter."
                  : "Ask something in the playground, or call the API with a key."}
              </EmptyState>
            </Card>
          ))}
      </div>
    </Page>
  );
}

function Results({ first, path, dimmed }: { first: History; path: string; dimmed: boolean }) {
  const [more, setMore] = useState<History[]>([]);
  const [open, setOpen] = useState<RequestRecord | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pages = [first, ...more];
  const next = pages[pages.length - 1].nextBefore;
  const loadMore = async () => {
    setBusy(true);
    setError(null);
    try {
      const page = await api<History>(`${path}${path.includes("?") ? "&" : "?"}before=${next}`);
      setMore((previous) => [...previous, page]);
    } catch (failure) {
      setError(errorText(failure));
    }
    setBusy(false);
  };
  return (
    <>
      <Card flush className={cn("overflow-hidden transition-opacity", dimmed && "opacity-60")}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead className="border-b border-line">
              <tr>
                <th scope="col" className={th}>When</th>
                <th scope="col" className={th}>Task</th>
                <th scope="col" className={th}>Model</th>
                <th scope="col" className={th}>Result</th>
                <th scope="col" className={th}>Checks</th>
                <th scope="col" className={cn(th, "text-right")}>Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {pages.flatMap((page) => page.requests).map((request) => (
                <tr key={request.id} className="relative transition-colors hover:bg-sunken/60">
                  <td className={cn(td, "whitespace-nowrap")}>
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(request);
                        setShown(true);
                      }}
                      className="after:absolute after:inset-0"
                    >
                      <span className="sr-only">Open request from </span>
                      {clock(request.createdAt)}
                    </button>
                  </td>
                  <td className={cn(td, "whitespace-nowrap text-ink-muted")}>{taskLabel(request.taskType)}</td>
                  <td className={td}>
                    {request.provider === "none" ? (
                      <span className="text-ink-faint">None available</span>
                    ) : (
                      <span className="flex items-center gap-2">
                        <ProviderDot provider={request.provider} />
                        <span className="max-w-72 truncate">{request.model}</span>
                      </span>
                    )}
                  </td>
                  <td className={td}>
                    <Chip tone={resultOf(request).tone}>{resultOf(request).text}</Chip>
                  </td>
                  <td className={cn(td, "whitespace-nowrap text-ink-muted")}>
                    <Checked request={request} />
                  </td>
                  <td className={cn(td, "text-right font-mono text-xs whitespace-nowrap")}>
                    {duration(request.latencyMs)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {error && <Notice tone="bad">{error}</Notice>}
      {next && (
        <div className="text-center">
          <Button variant="secondary" busy={busy} onClick={loadMore}>
            Load older requests
          </Button>
        </div>
      )}
      <Sheet
        open={shown}
        onClose={() => setShown(false)}
        title="Request"
        description={open ? clock(open.createdAt) : undefined}
      >
        {open && <Details request={open} />}
      </Sheet>
    </>
  );
}

function Checked({ request }: { request: RequestRecord }) {
  const { status, checks } = request.verification;
  if (status === "unchecked" || !checks.length) return "Not checked";
  return (
    <span className={status === "passed" ? "text-ok" : "text-bad"}>
      {checks.filter((check) => check.passed).length} of {checks.length} passed
    </span>
  );
}

function Details({ request }: { request: RequestRecord }) {
  const facts: [string, React.ReactNode][] = [
    ["Request ID", <span key="id" className="font-mono text-xs break-all">{request.id}</span>],
    ["Model", request.provider === "none" ? "None available" : `${request.model} (${request.provider})`],
    ["Task", taskLabel(request.taskType)],
    ["Priority", PRIORITY_LABELS[request.priority as keyof typeof PRIORITY_LABELS] ?? request.priority],
    ["Time", duration(request.latencyMs)],
    ["Tokens", `${count(request.inputTokens)} in, ${count(request.outputTokens)} out`],
    ["Rating", request.feedback === null ? "Not rated" : request.feedback ? "Good" : "Bad"],
  ];
  return (
    <div className="space-y-6 px-6 pb-10">
      {request.error && (
        <Notice tone={isStopped(request) ? "neutral" : "bad"} title={isStopped(request) ? "Stopped early" : "Why it failed"}>
          {request.error}
        </Notice>
      )}
      {request.reason && <p className="text-ink-muted">{request.reason}</p>}
      <dl className="space-y-2 border-y border-line py-4 text-[13px]">
        {facts.map(([name, value]) => (
          <div key={name} className="flex justify-between gap-6">
            <dt className="shrink-0 text-ink-faint">{name}</dt>
            <dd className="min-w-0 text-right break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {request.verification.checks.length > 0 && (
        <section>
          <h3 className="mb-2 font-semibold">Checks</h3>
          <ul className="space-y-1.5 text-[13px]">
            {request.verification.checks.map((check, index) => (
              <li key={index}>
                <span className={cn("font-medium", check.passed ? "text-ok" : "text-bad")}>
                  {check.passed ? "Passed" : "Failed"}
                </span>{" "}
                {check.name}
                {check.detail && <span className="text-ink-faint">: {check.detail}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {request.promptText || request.responseText ? (
        <>
          <section>
            <h3 className="mb-2 font-semibold">Prompt</h3>
            <p className="rounded-md bg-sunken p-4 break-words whitespace-pre-wrap">{request.promptText}</p>
          </section>
          {request.responseText && (
            <section>
              <h3 className="mb-2 font-semibold">Answer</h3>
              <Markdown text={request.responseText} />
            </section>
          )}
        </>
      ) : (
        <p className="text-[13px] text-ink-faint">
          The text of this request was not kept. Set <code className="font-mono">LOG_FULL_PROMPTS=true</code> on the
          server to keep prompts and answers here.
        </p>
      )}
    </div>
  );
}
