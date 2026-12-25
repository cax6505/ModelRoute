"use client";

import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import {
  Button,
  Card,
  Chip,
  Field,
  IconButton,
  LoadError,
  LoadingCards,
  Notice,
  Page,
  ProviderDot,
  SegmentedControl,
} from "@/components/design-system";
import { useWorkspace } from "@/components/workspace";
import { api, errorText, useApi } from "@/lib/client";
import type { BenchmarkReport } from "@/lib/core/benchmark";
import {
  TASK_TYPES,
  type Policy,
  type PriorityMode,
  type ProviderName,
  type RoutingDecision,
  type TaskType,
} from "@/lib/core/types";
import { percent, PRIORITY_LABELS, taskLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

const PRIORITIES = (Object.keys(PRIORITY_LABELS) as PriorityMode[]).map((value) => ({
  value,
  label: PRIORITY_LABELS[value],
}));

export default function PolicyPage() {
  const { data, error, reload } = useApi<{ policies: Policy[] }>("/api/rules");
  const [task, setTask] = useState<TaskType>("code_generation");
  const [priority, setPriority] = useState<PriorityMode>("quality");
  const saved = data?.policies.find((item) => item.taskType === task && item.priority === priority);
  return (
    <Page
      title="Routing policy"
      description="Models are ranked by evidence. If you would rather decide yourself, set a fixed order for any kind of task."
    >
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          {error && <LoadError message={error} retry={reload} />}
          {!data && !error && <LoadingCards count={1} />}
          {data && (
            <Card title="Order of models">
              <div className="space-y-5">
                <div className="flex flex-wrap items-center gap-2">
                  {TASK_TYPES.map((type) => {
                    const fixed = data.policies.some(
                      (item) => item.taskType === type && item.priority === priority,
                    );
                    return (
                      <button
                        key={type}
                        type="button"
                        aria-pressed={task === type}
                        onClick={() => setTask(type)}
                        className={cn(
                          "inline-flex h-8 items-center gap-1.5 rounded-sm border px-3 text-[13px] transition-colors",
                          task === type
                            ? "border-ink bg-ink text-canvas"
                            : "border-line-strong text-ink-muted hover:bg-sunken",
                        )}
                      >
                        {taskLabel(type)}
                        {fixed && (
                          <>
                            <span aria-hidden="true" className="size-1.5 rounded-full bg-signal" />
                            <span className="sr-only">(fixed order)</span>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
                <SegmentedControl label="Priority" options={PRIORITIES} value={priority} onChange={setPriority} />
                <Editor
                  key={`${task}:${priority}:${JSON.stringify(saved?.candidates ?? null)}`}
                  task={task}
                  priority={priority}
                  saved={saved}
                  onChanged={reload}
                />
              </div>
            </Card>
          )}
        </div>
        <div className="space-y-6">
          <Preview />
          <Classifier />
        </div>
      </div>
    </Page>
  );
}

interface Choice {
  provider: ProviderName;
  model: string;
}
const keyOf = (choice: Choice) => `${choice.provider}/${choice.model}`;

function Editor({
  task,
  priority,
  saved,
  onChanged,
}: {
  task: TaskType;
  priority: PriorityMode;
  saved: Policy | undefined;
  onChanged: () => Promise<void>;
}) {
  const { owner, overview } = useWorkspace();
  const original = [...(saved?.candidates ?? [])]
    .sort((a, b) => b.weight - a.weight)
    .map(({ provider, model }) => ({ provider, model }));
  const [order, setOrder] = useState<Choice[]>(original);
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const available = (overview?.providers ?? []).flatMap((provider) =>
    provider.configured
      ? provider.models.map((model) => ({
          provider: provider.name,
          model: model.id,
          label: `${model.name} (${provider.label})`,
        }))
      : [],
  );
  const label = (choice: Choice) =>
    available.find((item) => keyOf(item) === keyOf(choice))?.label ?? `${choice.model} (not connected)`;
  const chosen = new Set(order.map(keyOf));
  const changed = JSON.stringify(order) !== JSON.stringify(original);
  const move = (from: number, to: number) => {
    const next = [...order];
    next.splice(to, 0, ...next.splice(from, 1));
    setOrder(next);
  };
  const act = async (kind: "save" | "clear") => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === "save") {
        await api("/api/rules", {
          method: "PUT",
          body: {
            taskType: task,
            priority,
            candidates: order.map((choice, index) => ({ ...choice, weight: 100 - index * 5 })),
          },
        });
      } else {
        await api(`/api/rules?taskType=${task}&priority=${priority}`, { method: "DELETE" });
      }
      await onChanged();
    } catch (failure) {
      setError(errorText(failure));
    }
    setBusy(null);
  };

  return (
    <fieldset disabled={!owner} className="min-w-0 space-y-4">
      {order.length ? (
        <ol className="divide-y divide-line rounded-md border border-line">
          {order.map((choice, index) => (
            <li key={keyOf(choice)} className="flex items-center gap-3 py-1.5 pr-2 pl-4">
              <span className="w-4 font-mono text-xs text-ink-faint">{index + 1}</span>
              <ProviderDot provider={choice.provider} />
              <span className="min-w-0 flex-1 truncate">{label(choice)}</span>
              <span className="flex">
                <IconButton label={`Move ${choice.model} up`} disabled={index === 0} onClick={() => move(index, index - 1)}>
                  <ArrowUp aria-hidden="true" className="size-4" />
                </IconButton>
                <IconButton
                  label={`Move ${choice.model} down`}
                  disabled={index === order.length - 1}
                  onClick={() => move(index, index + 1)}
                >
                  <ArrowDown aria-hidden="true" className="size-4" />
                </IconButton>
                <IconButton
                  label={`Remove ${choice.model}`}
                  onClick={() => setOrder(order.filter((_, position) => position !== index))}
                >
                  <X aria-hidden="true" className="size-4" />
                </IconButton>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="rounded-md bg-sunken px-4 py-3 text-ink-muted">
          {owner
            ? "Ranked by evidence. Add a model below to set your own order instead."
            : "Ranked by evidence. Only the owner can set a fixed order."}
        </p>
      )}
      {owner && order.length < 20 && (
        <select
          aria-label="Add a model"
          value=""
          onChange={(event) => {
            const pick = available.find((item) => keyOf(item) === event.target.value);
            if (pick) setOrder([...order, { provider: pick.provider, model: pick.model }]);
          }}
          className="field h-10 py-0"
        >
          <option value="">Add a model</option>
          {available
            .filter((item) => !chosen.has(keyOf(item)))
            .map((item) => (
              <option key={keyOf(item)} value={keyOf(item)}>
                {item.label}
              </option>
            ))}
        </select>
      )}
      {order.length > 0 && (
        <p className="text-xs text-ink-faint">Only these models are used, from the top. The next one is tried if one fails.</p>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
      {owner && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={!changed || !order.length || busy !== null} busy={busy === "save"} onClick={() => void act("save")}>
            Save order
          </Button>
          {saved && (
            <Button variant="secondary" disabled={busy !== null} busy={busy === "clear"} onClick={() => void act("clear")}>
              Go back to evidence
            </Button>
          )}
          {changed && (
            <Button variant="ghost" disabled={busy !== null} onClick={() => setOrder(original)}>
              Discard changes
            </Button>
          )}
        </div>
      )}
    </fieldset>
  );
}

function Preview() {
  const [prompt, setPrompt] = useState("");
  const [priority, setPriority] = useState<PriorityMode>("quality");
  const [decision, setDecision] = useState<RoutingDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ decision: RoutingDecision }>("/api/rules/simulate", { body: { prompt, priority } });
      setDecision(result.decision);
    } catch (failure) {
      setDecision(null);
      setError(errorText(failure));
    }
    setBusy(false);
  };
  return (
    <Card title="Preview a decision" description="See which model a prompt would go to. Nothing is sent and no quota is used.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Prompt">
          {(props) => (
            <textarea {...props} rows={3} required value={prompt} onChange={(event) => setPrompt(event.target.value)} className="field" />
          )}
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl label="Priority to preview" options={PRIORITIES} value={priority} onChange={setPriority} />
          <Button type="submit" variant="secondary" busy={busy} disabled={!prompt.trim()}>
            Preview
          </Button>
        </div>
      </form>
      <div aria-live="polite" className="mt-5 empty:hidden">
        {error && <Notice tone="bad">{error}</Notice>}
        {decision && (
          <div className="space-y-3">
            <p className="flex flex-wrap items-center gap-2">
              <Chip tone="signal">{taskLabel(decision.taskType)}</Chip>
              <span className="text-ink-muted">{decision.reason}</span>
            </p>
            {decision.ranked.length ? (
              <ol className="divide-y divide-line border-y border-line text-[13px]">
                {decision.ranked.slice(0, 6).map((item, index) => (
                  <li key={keyOf(item)} className="flex items-center gap-3 py-2">
                    <span className="w-4 font-mono text-xs text-ink-faint">{index + 1}</span>
                    <ProviderDot provider={item.provider} />
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    <span className="text-ink-faint">
                      {item.evidence.trials ? `passed ${item.evidence.passes} of ${item.evidence.trials}` : "untested"}
                    </span>
                    <span className="w-12 text-right font-mono text-xs">{item.score.toFixed(2)}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <Notice>No model can take this prompt right now.</Notice>
            )}
            {decision.skipped.length > 0 && (
              <details className="text-[13px]">
                <summary className="text-ink-muted hover:text-ink">Skipped models ({decision.skipped.length})</summary>
                <ul className="mt-2 space-y-1 text-ink-faint">
                  {decision.skipped.map((item) => (
                    <li key={keyOf(item)} className="break-words">
                      {item.model}: {item.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function Classifier() {
  const [report, setReport] = useState<BenchmarkReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setReport(await api<BenchmarkReport>("/api/eval", { method: "POST" }));
    } catch (failure) {
      setError(errorText(failure));
    }
    setBusy(false);
  };
  return (
    <Card
      title="Task detection"
      description="Runs the built-in labelled prompts through the detector that decides what kind of task a prompt is."
      action={
        <Button variant="secondary" size="sm" busy={busy} onClick={run}>
          {report ? "Run again" : "Test it"}
        </Button>
      }
    >
      {error && <Notice tone="bad">{error}</Notice>}
      {report && (
        <div className="space-y-4">
          <p>
            <span className="font-display text-[28px] font-semibold">{percent(report.correct, report.total)}</span>{" "}
            <span className="text-ink-muted">
              right, {report.correct} of {report.total} prompts
            </span>
          </p>
          <dl className="grid gap-x-8 gap-y-1.5 text-[13px] sm:grid-cols-2">
            {Object.entries(report.byTask).map(([task, result]) => (
              <div key={task} className="flex justify-between gap-4">
                <dt className="text-ink-muted">{taskLabel(task)}</dt>
                <dd className="font-mono text-xs">
                  {result.correct}/{result.total}
                </dd>
              </div>
            ))}
          </dl>
          {report.confusion.length > 0 && (
            <p className="text-xs text-ink-faint">
              Mix-ups:{" "}
              {report.confusion
                .map((item) => `${taskLabel(item.expected)} read as ${taskLabel(item.actual)} (${item.count})`)
                .join(", ")}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
