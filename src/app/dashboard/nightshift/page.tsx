"use client";

import { MoonStar } from "lucide-react";
import { useState } from "react";
import type { NightShiftStatus } from "@/app/api/nightshift/route";
import {
  Button,
  Card,
  ConfirmButton,
  EmptyState,
  LoadError,
  LoadingCards,
  Notice,
  Page,
  ProviderDot,
  Switch,
  td,
  th,
} from "@/components/design-system";
import { useWorkspace } from "@/components/workspace";
import { api, errorText, useApi } from "@/lib/client";
import { TASK_TYPES } from "@/lib/core/types";
import { clock, count, percent, plural, relative, taskLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

type Action = "enable" | "disable" | "run" | "forget-prompts" | "reset-evidence";

export default function NightShiftPage() {
  const { owner } = useWorkspace();
  const { data, error, reload, setData } = useApi<NightShiftStatus>("/api/nightshift");
  const [busy, setBusy] = useState<Action | null>(null);
  const [message, setMessage] = useState<{ tone: "neutral" | "bad"; text: string } | null>(null);

  const act = async (action: Action) => {
    setBusy(action);
    setMessage(null);
    try {
      const next = await api<NightShiftStatus & { message: string | null }>("/api/nightshift", {
        body: { action },
      });
      setData(next);
      if (next.message) setMessage({ tone: "neutral", text: next.message });
    } catch (failure) {
      setMessage({ tone: "bad", text: errorText(failure) });
    }
    setBusy(null);
  };

  return (
    <Page
      title="Night Shift"
      description="Free limits reset every day whether you use them or not. Night Shift spends what is left re-running your own prompts, so routing learns which model is best at your work."
    >
      <div className="space-y-6">
        {error && <LoadError message={error} retry={reload} />}
        {!data && !error && <LoadingCards />}
        {data && (
          <>
            <Card>
              <div className="flex flex-wrap items-center gap-x-8 gap-y-5">
                <div className="flex min-w-0 flex-1 basis-80 items-start gap-4">
                  {owner && (
                    <Switch
                      label="Night Shift"
                      checked={data.enabled}
                      disabled={busy !== null}
                      onChange={(on) => void act(on ? "enable" : "disable")}
                    />
                  )}
                  <div>
                    <p className="text-base font-medium">
                      {data.enabled ? "Night Shift is on" : "Night Shift is off"}
                    </p>
                    <p className="mt-1 max-w-xl text-ink-muted">
                      {!owner
                        ? "Only the owner can switch it on or start a run. Prompts from visitors are never saved."
                        : data.enabled
                          ? `${plural(data.samples, "prompt")} saved to learn from. Next run ${relative(data.nextRunAt)}, before free limits reset.`
                          : "Turning it on saves a sample of your prompts in your own database and sends them to the other free models you have connected. Prompts containing API keys or passwords are left out, but personal details are not detected, so leave this off for private work."}
                    </p>
                  </div>
                </div>
                {owner && (
                  <div className="flex flex-wrap gap-2">
                    {data.samples > 0 && (
                      <ConfirmButton
                        variant="ghost"
                        disabled={busy !== null}
                        title="Forget saved prompts?"
                        body={`This deletes ${plural(data.samples, "saved prompt")}. What has already been learned from them stays.`}
                        confirm="Forget prompts"
                        onConfirm={() => act("forget-prompts")}
                      >
                        Forget prompts
                      </ConfirmButton>
                    )}
                    <Button
                      variant="secondary"
                      disabled={!data.enabled || !data.samples || busy !== null}
                      busy={busy === "run"}
                      onClick={() => void act("run")}
                    >
                      {busy === "run" ? "Testing models" : "Run now"}
                    </Button>
                  </div>
                )}
              </div>
            </Card>
            <div aria-live="polite" className="empty:hidden">
              {busy === "run" && (
                <Notice tone="neutral">This takes up to 45 seconds. You can leave this page.</Notice>
              )}
              {message && <Notice tone={message.tone}>{message.text}</Notice>}
            </div>
            <Evidence data={data} busy={busy !== null} onReset={owner ? () => act("reset-evidence") : undefined} />
            <Runs runs={data.runs} />
          </>
        )}
      </div>
    </Page>
  );
}

function Evidence({
  data,
  busy,
  onReset,
}: {
  data: NightShiftStatus;
  busy: boolean;
  /** Left out for visitors. */
  onReset?: () => Promise<void>;
}) {
  const tested = data.matrix.filter((row) => TASK_TYPES.some((task) => row.results[task].trials > 0));
  const untested = data.matrix.length - tested.length;
  return (
    <Card
      flush
      title="What has been learned"
      description="Answers that passed, out of answers judged, for each model and kind of task. Checks, your ratings and Night Shift all count."
      action={
        onReset && tested.length > 0 && (
          <ConfirmButton
            variant="ghost"
            size="sm"
            disabled={busy}
            title="Reset everything learned?"
            body="Routing goes back to its starting estimates for every model. This cannot be undone."
            confirm="Reset evidence"
            onConfirm={onReset}
          >
            Reset
          </ConfirmButton>
        )
      }
    >
      {tested.length ? (
        <>
          <div className="overflow-x-auto px-5 pb-3" tabIndex={0} role="region" aria-label="Evidence by model and task">
            <table className="w-full min-w-[860px] border-separate border-spacing-0.5 text-[13px]">
              <thead>
                <tr>
                  <th scope="col" className="py-2 pr-4 text-left text-xs font-medium text-ink-faint">
                    Model
                  </th>
                  {TASK_TYPES.map((task) => (
                    <th key={task} scope="col" className="w-[9.5%] py-2 text-center text-xs font-medium text-ink-faint">
                      {taskLabel(task)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tested.map((row) => (
                  <tr key={`${row.provider}/${row.model}`}>
                    <th scope="row" className="py-1 pr-4 text-left font-normal whitespace-nowrap">
                      <span className="flex items-center gap-2">
                        <ProviderDot provider={row.provider} />
                        {row.name}
                      </span>
                    </th>
                    {TASK_TYPES.map((task) => (
                      <Cell key={task} {...row.results[task]} label={`${row.name}, ${taskLabel(task)}`} />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 text-xs text-ink-faint">
            <span className="flex items-center gap-2">
              0%
              <span
                aria-hidden="true"
                className="h-2 w-28 rounded-full"
                style={{
                  background:
                    "linear-gradient(90deg, color-mix(in srgb, var(--scale) 6%, var(--surface)), color-mix(in srgb, var(--scale) 60%, var(--surface)))",
                }}
              />
              100% passed
            </span>
            {untested > 0 && <span>{plural(untested, "connected model")} not tested yet</span>}
          </div>
        </>
      ) : (
        <EmptyState title="Nothing learned yet" icon={<MoonStar aria-hidden="true" className="size-6" />}>
          Ask for code with tests or JSON in the playground, or rate an answer. Each one adds evidence here.
        </EmptyState>
      )}
    </Card>
  );
}

function Cell({ trials, passes, label }: { trials: number; passes: number; label: string }) {
  return (
    <td
      title={trials ? `${label}: ${percent(passes, trials)} passed` : `${label}: not tested`}
      className={cn("rounded-[5px] py-1.5 text-center font-mono text-xs", !trials && "text-ink-faint")}
      style={{
        background: trials
          ? `color-mix(in srgb, var(--scale) ${Math.round(6 + (passes / trials) * 54)}%, var(--surface))`
          : undefined,
      }}
    >
      {trials ? `${passes}/${trials}` : "·"}
    </td>
  );
}

const TRIGGERS: Record<string, string> = { scheduled: "Scheduled", cron: "Scheduled", manual: "Started by you" };

function Runs({ runs }: { runs: NightShiftStatus["runs"] }) {
  if (!runs.length) return null;
  return (
    <Card flush title="Past runs">
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Past runs">
        <table className="w-full min-w-[640px]">
          <thead className="border-y border-line">
            <tr>
              <th scope="col" className={th}>When</th>
              <th scope="col" className={th}>Started</th>
              <th scope="col" className={th}>Models</th>
              <th scope="col" className={th}>Passed</th>
              <th scope="col" className={th}>Result</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {runs.map((run) => {
              const summary = run.summary;
              const judged = (summary?.passed ?? 0) + (summary?.failed ?? 0);
              return (
                <tr key={run.id}>
                  <td className={cn(td, "whitespace-nowrap")}>{clock(run.startedAt)}</td>
                  <td className={cn(td, "whitespace-nowrap text-ink-muted")}>{TRIGGERS[run.trigger] ?? run.trigger}</td>
                  <td className={td}>{count(summary?.models ?? 0)}</td>
                  <td className={cn(td, "whitespace-nowrap")}>{judged ? `${summary.passed} of ${judged}` : "–"}</td>
                  <td className={cn(td, "text-ink-muted")}>
                    {!run.finishedAt
                      ? "Still running, or interrupted"
                      : summary?.note ||
                        summary?.leaders
                          ?.map((leader) => `${taskLabel(leader.taskType)}: ${leader.model}`)
                          .join("; ") ||
                        plural(summary?.calls ?? 0, "call")}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
