/** The observatory's published data and what the public page derives from it. */

import type { ProviderName } from "@/lib/core/types";

export interface ObservatoryResult {
  provider: ProviderName;
  model: string;
  name: string;
  /** Test ID to outcome; null when the provider gave no answer. */
  tests: Record<string, boolean | null>;
  medianMs: number | null;
}

export interface ObservatoryRun {
  setVersion: number;
  startedAt: number;
  finishedAt: number;
  results: ObservatoryResult[];
}

export interface ObservatoryData {
  runs: ObservatoryRun[];
}

export const KEEP_RUNS = 90;
/** Fewer answers than this is too little to rank a model on. */
const MIN_ANSWERED = 8;
/** Compare with a median of recent runs, so one odd day is not called drift. */
const DRIFT_RUNS = 7;
const DRIFT_STEP = 0.2;

export function tally(result: ObservatoryResult) {
  const outcomes = Object.values(result.tests).filter((outcome) => outcome !== null);
  return { passed: outcomes.filter(Boolean).length, answered: outcomes.length };
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export interface Standing {
  result: ObservatoryResult;
  passed: number;
  answered: number;
  ranked: boolean;
  /** Pass rate per run, oldest first; null when it was not measured. */
  history: Array<{ at: number; rate: number | null }>;
  /** How far the latest score is from the recent median, once that is large. */
  drift: number | null;
}

export function standings(data: ObservatoryData): Standing[] {
  const latest = data.runs.at(-1);
  if (!latest) return [];
  const comparable = data.runs.filter((run) => run.setVersion === latest.setVersion);
  return latest.results
    .map((result) => {
      const history = comparable.slice(-30).map((run) => {
        const match = run.results.find(
          (item) => item.provider === result.provider && item.model === result.model,
        );
        const score = match && tally(match);
        return {
          at: run.startedAt,
          rate: score && score.answered >= MIN_ANSWERED ? score.passed / score.answered : null,
        };
      });
      const { passed, answered } = tally(result);
      const now = history.at(-1)?.rate ?? null;
      const before = history
        .slice(-1 - DRIFT_RUNS, -1)
        .flatMap((point) => (point.rate === null ? [] : [point.rate]));
      const usual = before.length >= 3 ? median(before) : null;
      const change = now !== null && usual !== null ? now - usual : 0;
      return {
        result,
        passed,
        answered,
        ranked: answered >= MIN_ANSWERED,
        history,
        drift: Math.abs(change) >= DRIFT_STEP - 1e-9 ? change : null,
      };
    })
    .sort(
      (a, b) =>
        Number(b.ranked) - Number(a.ranked) ||
        b.passed / (b.answered || 1) - a.passed / (a.answered || 1) ||
        (a.result.medianMs ?? Infinity) - (b.result.medianMs ?? Infinity),
    );
}
