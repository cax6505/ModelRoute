"use client";

import { useState } from "react";
import type { Stats } from "@/app/api/stats/route";
import {
  Card,
  EmptyState,
  LoadError,
  LoadingCards,
  Page,
  ProviderDot,
  SegmentedControl,
  Stat,
  td,
  th,
} from "@/components/design-system";
import { useApi } from "@/lib/client";
import { compact, count, duration, percent, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const PERIODS = [
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
] as const;

export default function AnalyticsPage() {
  const [period, setPeriod] = useState<Stats["period"]>("7d");
  const { data, error, reload, stale } = useApi<Stats>(`/api/stats?period=${period}`);
  return (
    <Page
      title="Analytics"
      description="How much you have asked, how quickly it was answered, and how often answers passed their checks."
      action={<SegmentedControl label="Period" options={PERIODS} value={period} onChange={setPeriod} />}
    >
      <div className="space-y-6">
        {error && <LoadError message={error} retry={reload} />}
        {!data && !error && <LoadingCards />}
        {data && (
          <div className={cn("space-y-6 transition-opacity", stale && "opacity-60")}>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <Stat
                label="Requests"
                value={compact(data.requests)}
                note={`${plural(data.requests - data.answered, "failure")}, ${plural(data.fallbacks, "answer")} from a backup`}
              />
              <Stat
                label="Answers that passed checks"
                value={percent(data.passed, data.checked)}
                note={data.checked ? `${count(data.passed)} of ${count(data.checked)} checked` : "nothing checked yet"}
              />
              <Stat
                label="Typical time"
                value={duration(data.p50)}
                note={data.p95 === null ? "no answers yet" : `95% finish within ${duration(data.p95)}`}
              />
              <Stat label="Tokens" value={compact(data.tokens)} note="for $0.00" />
            </div>
            <Card title={data.period === "24h" ? "Requests by hour" : "Requests by day"}>
              {data.requests ? (
                <Bars key={data.period} data={data} />
              ) : (
                <EmptyState title="No requests in this period">They appear here as soon as you ask something.</EmptyState>
              )}
            </Card>
            {data.byModel.length > 0 && <ByModel rows={data.byModel} />}
          </div>
        )}
      </div>
    </Page>
  );
}

/** Round the top of the axis up to a number whose half is whole. */
function axisTop(value: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  const step = [1, 2, 4, 6, 8, 10].find((multiple) => multiple * power >= value)!;
  return Math.max(2, step * power);
}

function Bars({ data }: { data: Stats }) {
  const [active, setActive] = useState<number | null>(null);
  const hourly = data.period === "24h";
  const top = axisTop(Math.max(...data.series.map((point) => point.answered + point.failed)));
  const anyFailed = data.series.some((point) => point.failed);
  // Daily buckets start at midnight UTC, so they are labelled in UTC too.
  const label = (start: number) =>
    new Date(start).toLocaleString(
      undefined,
      hourly ? { hour: "numeric" } : { month: "short", day: "numeric", timeZone: "UTC" },
    );
  const every = Math.ceil(data.series.length / 7);
  const point = active === null ? null : data.series[active];
  return (
    <figure>
      <figcaption className="mb-4 flex min-h-5 flex-wrap items-center gap-x-5 gap-y-1 text-xs text-ink-muted">
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-[3px] bg-[var(--chart)]" />
          Answered
        </span>
        {anyFailed && (
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2.5 rounded-[3px] bg-bad" />
            Failed
          </span>
        )}
        {point && (
          <span className="ml-auto text-ink">
            {label(point.start)}: {count(point.answered)} answered, {count(point.failed)} failed
          </span>
        )}
      </figcaption>
      <div aria-hidden="true" className="flex gap-3" onPointerLeave={() => setActive(null)}>
        <div className="flex h-56 flex-col justify-between text-right font-mono text-[11px] leading-none text-ink-faint">
          <span>{compact(top)}</span>
          <span>{compact(top / 2)}</span>
          <span>0</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-56">
            {[0, 50, 100].map((line) => (
              <span key={line} className="absolute inset-x-0 border-t border-line" style={{ top: `${line}%` }} />
            ))}
            <div className="absolute inset-0 flex">
              {data.series.map((item, index) => (
                <div
                  key={item.start}
                  onPointerEnter={() => setActive(index)}
                  onPointerDown={() => setActive(index)}
                  className={cn("flex h-full flex-1 items-end justify-center px-[1px]", active === index && "bg-sunken")}
                >
                  <div className="grow-up flex h-full w-full max-w-6 flex-col justify-end gap-0.5">
                    {item.failed > 0 && (
                      <span
                        className="block rounded-t-[4px] bg-bad"
                        style={{ height: `${(item.failed / top) * 100}%`, minHeight: 2 }}
                      />
                    )}
                    {item.answered > 0 && (
                      <span
                        className={cn("block bg-[var(--chart)]", !item.failed && "rounded-t-[4px]")}
                        style={{ height: `${(item.answered / top) * 100}%`, minHeight: 2 }}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="mt-2 flex text-[11px] text-ink-faint">
            {data.series.map((item, index) => (
              <span key={item.start} className="relative h-4 flex-1">
                {index % every === 0 && (
                  <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{label(item.start)}</span>
                )}
              </span>
            ))}
          </div>
        </div>
      </div>
      <details className="mt-4 text-[13px]">
        <summary className="text-ink-muted hover:text-ink">Show as a table</summary>
        <table className="mt-3 w-full max-w-md">
          <thead>
            <tr className="text-left text-xs text-ink-faint">
              <th scope="col" className="py-1 font-medium">{hourly ? "Hour" : "Day (UTC)"}</th>
              <th scope="col" className="py-1 text-right font-medium">Answered</th>
              <th scope="col" className="py-1 text-right font-medium">Failed</th>
            </tr>
          </thead>
          <tbody>
            {data.series.map((item) => (
              <tr key={item.start} className="border-t border-line">
                <td className="py-1">{label(item.start)}</td>
                <td className="py-1 text-right font-mono text-xs">{count(item.answered)}</td>
                <td className="py-1 text-right font-mono text-xs">{count(item.failed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function ByModel({ rows }: { rows: Stats["byModel"] }) {
  const most = Math.max(...rows.map((row) => row.requests));
  return (
    <Card flush title="By model" className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px]">
          <thead className="border-y border-line">
            <tr>
              <th scope="col" className={th}>Model</th>
              <th scope="col" className={cn(th, "w-1/4")}>Requests</th>
              <th scope="col" className={cn(th, "text-right")}>Typical time</th>
              <th scope="col" className={cn(th, "text-right")}>95% within</th>
              <th scope="col" className={cn(th, "text-right")}>Passed checks</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr key={`${row.provider}/${row.model}`}>
                <td className={td}>
                  <span className="flex items-center gap-2">
                    <ProviderDot provider={row.provider} />
                    <span className="break-all">{row.model}</span>
                  </span>
                </td>
                <td className={td}>
                  <span className="flex items-center gap-3">
                    <span aria-hidden="true" className="h-2 flex-1">
                      <span
                        className="block h-full rounded-r-[4px] bg-[var(--chart)]"
                        style={{ width: `${(row.requests / most) * 100}%` }}
                      />
                    </span>
                    <span className="w-10 text-right font-mono text-xs">{count(row.requests)}</span>
                  </span>
                </td>
                <td className={cn(td, "text-right font-mono text-xs")}>{duration(row.p50)}</td>
                <td className={cn(td, "text-right font-mono text-xs")}>{duration(row.p95)}</td>
                <td className={cn(td, "text-right font-mono text-xs")}>
                  {row.checked ? `${row.passed}/${row.checked}` : "–"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
