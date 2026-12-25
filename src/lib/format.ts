import type { TaskType } from "@/lib/core/types";

export const TASK_LABELS: Record<TaskType, string> = {
  code_generation: "Code",
  summarization: "Summary",
  extraction: "Extraction",
  creative_writing: "Creative",
  reasoning: "Reasoning",
  simple_qa: "Quick facts",
  translation: "Translation",
  general: "General",
};
export const taskLabel = (task: string) => TASK_LABELS[task as TaskType] ?? task;

export const PRIORITY_LABELS = {
  quality: "Best answer",
  fast: "Fastest",
  cheap: "Save quota",
} as const;

export const count = (value: number) => value.toLocaleString("en-US");

export const compact = (value: number) =>
  value < 10_000
    ? count(value)
    : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);

export const plural = (value: number, one: string, many = `${one}s`) =>
  `${count(value)} ${value === 1 ? one : many}`;

export function duration(ms: number | null): string {
  if (ms === null) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

export const percent = (part: number, whole: number) =>
  whole ? `${Math.round((part / whole) * 100)}%` : "–";

/** "in 3 h" or "5 min ago". */
export function relative(time: number, now = Date.now()): string {
  const seconds = Math.round((time - now) / 1000);
  const size = Math.abs(seconds);
  if (size < 45) return seconds > 0 ? "in a moment" : "just now";
  const [value, unit] =
    size < 3_600
      ? [Math.round(size / 60), "min"]
      : size < 86_400
        ? [Math.round(size / 3_600), "h"]
        : [Math.round(size / 86_400), size < 129_600 ? "day" : "days"];
  return seconds > 0 ? `in ${value} ${unit}` : `${value} ${unit} ago`;
}

export const clock = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
