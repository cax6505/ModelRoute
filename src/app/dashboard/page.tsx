"use client";

import { ArrowUp, ChevronDown, Square, ThumbsDown, ThumbsUp } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  Button,
  buttonClass,
  Card,
  CopyButton,
  EmptyState,
  Field,
  IconButton,
  Kbd,
  Notice,
  Page,
  SegmentedControl,
} from "@/components/design-system";
import { Markdown } from "@/components/markdown";
import { ReceiptSlip, type ReceiptData } from "@/components/receipt";
import { useWorkspace } from "@/components/workspace";
import { api, errorText, readError } from "@/lib/client";
import { TASK_TYPES, type PriorityMode, type VerifySpec } from "@/lib/core/types";
import { PRIORITY_LABELS, taskLabel } from "@/lib/format";
import { readEvents } from "@/lib/sse";
import { cn } from "@/lib/utils";

const PRIORITIES = [
  { value: "quality", label: PRIORITY_LABELS.quality, hint: "Uses the model with the best record on this kind of task" },
  { value: "fast", label: PRIORITY_LABELS.fast, hint: "Favours the lowest response time" },
  { value: "cheap", label: PRIORITY_LABELS.cheap, hint: "Spends the most plentiful free allowance first" },
] as const;

const VERIFY_MODES = [
  { value: "auto", label: "Automatic", hint: "Checks whatever can be checked" },
  { value: "strict", label: "Hold until checked", hint: "Shows the answer only after it passes" },
  { value: "off", label: "Off" },
] as const;

const EXAMPLES: Array<{ label: string; prompt: string; tests?: string; json?: boolean }> = [
  {
    label: "Code with a test",
    prompt:
      "Write a JavaScript function slugify(text) that lowercases text, turns runs of non-alphanumeric characters into single hyphens, and trims hyphens from both ends.",
    tests:
      'assert(slugify("Hello, World!") === "hello-world");\nassert(slugify("  a  b  ") === "a-b");\nassert(slugify("--x--") === "x");',
  },
  {
    label: "Pull out JSON",
    prompt:
      'Return JSON with the keys name, date and total from this note: "Invoice for Priya Raman, 4 March 2026, amount due 1,280 euros."',
    json: true,
  },
  {
    label: "Work through a puzzle",
    prompt:
      "Three friends split a bill. Ana pays twice what Ben pays, and Cleo pays 6 more than Ben. The total is 66. What does each person pay?",
  },
];

interface Run {
  status: "waiting" | "streaming" | "done" | "stopped" | "failed";
  text: string;
  receipt: ReceiptData | null;
  error: string | null;
}

/** True when the text was cleared or swapped for another prompt, not edited. */
function isNewPrompt(before: string, after: string) {
  const longest = Math.min(before.length, after.length);
  let start = 0;
  while (start < longest && before[start] === after[start]) start++;
  let end = 0;
  while (end < longest - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return before.length > 0 && start + end <= longest * 0.2;
}

export default function PlaygroundPage() {
  const { owner, overview, reload } = useWorkspace();
  const [prompt, setPrompt] = useState("");
  const [priority, setPriority] = useState<PriorityMode>("quality");
  const [task, setTask] = useState("");
  const [mode, setMode] = useState<VerifySpec["mode"]>("auto");
  const [tests, setTests] = useState("");
  const [contains, setContains] = useState("");
  const [json, setJson] = useState(false);
  const [checksOpen, setChecksOpen] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const controller = useRef<AbortController | null>(null);
  const busy = run?.status === "waiting" || run?.status === "streaming";

  useEffect(() => () => controller.current?.abort(), []);

  const changePrompt = (next: string) => {
    // Checks that were already used belong to the old prompt. Left in place
    // they would fail good answers to the new one.
    if (run && isNewPrompt(prompt, next)) {
      setTests("");
      setContains("");
      setJson(false);
    }
    setPrompt(next);
  };

  const send = async () => {
    if (!prompt.trim() || busy) return;
    const abort = new AbortController();
    controller.current = abort;
    setRun({ status: "waiting", text: "", receipt: null, error: null });
    const update = (change: Partial<Run> | ((run: Run) => Partial<Run>)) =>
      setRun((previous) =>
        previous && controller.current === abort
          ? { ...previous, ...(typeof change === "function" ? change(previous) : change) }
          : previous,
      );
    const required = contains.split(",").map((item) => item.trim()).filter(Boolean);
    let finished = false;
    try {
      const response = await fetch("/api/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abort.signal,
        body: JSON.stringify({
          prompt,
          priority,
          stream: true,
          ...(task ? { taskHint: task } : {}),
          verify: {
            mode,
            ...(mode !== "off" && tests.trim() ? { tests } : {}),
            ...(mode !== "off" && json ? { json } : {}),
            ...(mode !== "off" && required.length ? { contains: required } : {}),
          },
        }),
      });
      if (!response.ok || !response.body) throw await readError(response);
      for await (const event of readEvents(response.body)) {
        if (event.name === "routing_decision") {
          update({ receipt: event.data as ReceiptData, status: "streaming" });
        } else if (event.name === "content") {
          const { content } = event.data as { content: string };
          update((current) => ({ text: current.text + content }));
        } else if (event.name === "done") {
          finished = true;
          update({ receipt: event.data as ReceiptData, status: "done" });
        } else if (event.name === "error") {
          finished = true;
          update({ status: "failed", error: (event.data as { error: string }).error });
        }
      }
      if (!finished) update({ status: "failed", error: "The connection closed before the answer finished." });
    } catch (error) {
      if (abort.signal.aborted) update({ status: "stopped" });
      else update({ status: "failed", error: errorText(error) });
    }
    void reload();
  };

  const extraChecks = Number(Boolean(tests.trim())) + Number(json) + Number(Boolean(contains.trim()));
  const readyModels =
    overview?.providers.flatMap((provider) => (provider.configured ? provider.models : [])).length ?? null;

  return (
    <Page
      title="Playground"
      description={`Ask anything. ModelRoute picks a free model, checks the answer, and shows you why.${
        owner ? "" : " This is a public site, so leave private information out."
      }`}
    >
      {owner && readyModels !== null && readyModels < 2 && (
        <div className="mb-5">
          <Notice
            title={readyModels ? "Only one model is connected" : "No models are connected"}
            action={
              <Link href="/dashboard/models" className={buttonClass("secondary", "sm")}>
                Add a free key
              </Link>
            }
          >
            {readyModels
              ? "It needs no key, but takes two requests a minute and gives short answers. A free key from any provider adds more."
              : "Add a key for any provider to start. They are all free."}
          </Notice>
        </div>
      )}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-5">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
            className="snow-top snow-foot rounded-lg border border-line bg-surface shadow-rest focus-within:shadow-raised"
          >
            <label htmlFor="prompt" className="sr-only">
              Prompt
            </label>
            <textarea
              id="prompt"
              value={prompt}
              onChange={(event) => changePrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void send();
                }
              }}
              rows={5}
              placeholder="What do you need?"
              className="block field-sizing-content max-h-[50vh] min-h-36 w-full resize-none rounded-t-lg bg-transparent px-5 py-4 text-base outline-none placeholder:text-ink-faint"
            />
            <div className="flex flex-wrap items-center gap-3 px-4 pb-4">
              <SegmentedControl label="Priority" options={PRIORITIES} value={priority} onChange={setPriority} />
              <select
                aria-label="Kind of task"
                value={task}
                onChange={(event) => setTask(event.target.value)}
                className="h-9 rounded-sm bg-transparent px-2 text-[13px] text-ink-muted hover:bg-sunken"
              >
                <option value="">Detect task</option>
                {TASK_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {taskLabel(type)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-expanded={checksOpen}
                aria-controls="checks"
                onClick={() => setChecksOpen(!checksOpen)}
                className="inline-flex h-9 items-center gap-1.5 rounded-sm px-2 text-[13px] text-ink-muted hover:bg-sunken"
              >
                {mode === "off" ? "Checks off" : extraChecks ? `Checks (${extraChecks} added)` : "Checks"}
                <ChevronDown
                  aria-hidden="true"
                  className={cn("size-3.5 transition-transform", checksOpen && "rotate-180")}
                />
              </button>
              <div className="ml-auto flex items-center gap-3">
                <span aria-hidden="true" className="hidden md:inline">
                  <Kbd>⌘ ↵</Kbd>
                </span>
                {/* Keys keep these two apart: reusing one element would let the
                    click on Stop go on to submit the form as Ask. */}
                {busy ? (
                  <Button
                    key="stop"
                    variant="secondary"
                    icon={<Square aria-hidden="true" className="size-3.5" />}
                    onClick={() => controller.current?.abort()}
                  >
                    Stop
                  </Button>
                ) : (
                  <Button key="ask" type="submit" disabled={!prompt.trim()} icon={<ArrowUp aria-hidden="true" className="size-4" />}>
                    Ask
                  </Button>
                )}
              </div>
            </div>
            {checksOpen && (
              <div id="checks" className="space-y-5 border-t border-line px-5 py-5">
                <SegmentedControl label="Checking" options={VERIFY_MODES} value={mode} onChange={setMode} />
                {mode !== "off" && (
                  <>
                    <Field
                      label="Tests for generated JavaScript"
                      hint="Each assert(…) runs against the answer in a sandbox with no network or file access."
                    >
                      {(props) => (
                        <textarea
                          {...props}
                          rows={3}
                          spellCheck={false}
                          value={tests}
                          onChange={(event) => setTests(event.target.value)}
                          placeholder={'assert(add(2, 3) === 5);'}
                          className="field font-mono text-[13px]"
                        />
                      )}
                    </Field>
                    <div className="grid gap-5 sm:grid-cols-2">
                      <Field label="Must mention" hint="Separate several with commas.">
                        {(props) => (
                          <input
                            {...props}
                            value={contains}
                            onChange={(event) => setContains(event.target.value)}
                            className="field"
                          />
                        )}
                      </Field>
                      <label className="flex items-center gap-2.5 self-center">
                        <input
                          type="checkbox"
                          checked={json}
                          onChange={(event) => setJson(event.target.checked)}
                          className="size-4 accent-[var(--accent-fill)]"
                        />
                        Must be valid JSON
                      </label>
                    </div>
                  </>
                )}
              </div>
            )}
          </form>

          {run ? (
            <Answer run={run} />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-1 text-[13px] text-ink-faint">Try one:</span>
              {EXAMPLES.map((example) => (
                <Button
                  key={example.label}
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setPrompt(example.prompt);
                    setTests(example.tests ?? "");
                    setJson(Boolean(example.json));
                    setContains("");
                    setChecksOpen(Boolean(example.tests || example.json));
                    if (mode === "off") setMode("auto");
                  }}
                >
                  {example.label}
                </Button>
              ))}
            </div>
          )}
        </div>

        <div className="xl:sticky xl:top-8">
          {run?.receipt ? (
            <ReceiptSlip data={run.receipt} className="rise">
              {run.status === "done" && run.receipt.id && <Feedback key={run.receipt.id} id={run.receipt.id} />}
            </ReceiptSlip>
          ) : (
            <div className="rounded-lg border border-dashed border-line-strong">
              <EmptyState title={busy ? "Choosing a model" : "Your receipt prints here"}>
                {busy
                  ? "Comparing what each model has passed and what free allowance is left."
                  : "Every answer comes with one: the model, the evidence behind the choice, and the checks it passed."}
              </EmptyState>
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}

function Answer({ run }: { run: Run }) {
  const busy = run.status === "waiting" || run.status === "streaming";
  const failedCheck = run.status === "done" && run.receipt?.verification?.status === "failed";
  return (
    <Card
      title="Answer"
      action={run.text && !busy ? <CopyButton text={run.text} label="Copy answer" /> : undefined}
    >
      <div aria-busy={busy} className="space-y-4 text-[15px] leading-relaxed">
        {failedCheck && (
          <Notice title="This answer did not pass its checks">
            Every model that was tried fell short. See the receipt for what failed.
          </Notice>
        )}
        {run.text ? (
          <div className={cn(run.status === "streaming" && "[&>div>:last-child]:caret")}>
            <Markdown text={run.text} />
          </div>
        ) : (
          busy && (
            <p role="status" className="caret text-ink-muted">
              {run.status === "streaming" ? "Writing" : "Working on it"}
            </p>
          )
        )}
        {run.error && (
          <Notice tone="bad" title="No answer">
            {run.error}
          </Notice>
        )}
        {run.status === "stopped" && <p className="text-[13px] text-ink-faint">You stopped this answer.</p>}
      </div>
      <p className="sr-only" role="status">
        {run.status === "done" ? "The answer is ready." : ""}
      </p>
    </Card>
  );
}

function Feedback({ id }: { id: string }) {
  const { owner } = useWorkspace();
  const [choice, setChoice] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rate = async (good: boolean) => {
    setChoice(good);
    setError(null);
    try {
      await api("/api/feedback", { body: { id, good } });
    } catch (failure) {
      setChoice(null);
      setError(errorText(failure));
    }
  };
  if (!owner) return null;
  return (
    <div className="flex items-center justify-between border-t border-dashed border-line-strong pt-3">
      <span role="status" className="text-ink-muted">
        {error ?? (choice === null ? "Was it any good?" : "Noted. This counts as evidence.")}
      </span>
      {choice === null && (
        <span className="flex">
          <IconButton label="Good answer" onClick={() => rate(true)}>
            <ThumbsUp aria-hidden="true" className="size-4" />
          </IconButton>
          <IconButton label="Bad answer" onClick={() => rate(false)}>
            <ThumbsDown aria-hidden="true" className="size-4" />
          </IconButton>
        </span>
      )}
    </div>
  );
}
