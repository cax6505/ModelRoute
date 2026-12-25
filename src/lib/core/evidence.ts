/**
 * Turns pass/fail results into a pass-rate estimate per model and task.
 *
 * Each model starts from a modest estimate worth PRIOR_STRENGTH results, so a
 * couple of lucky answers cannot take over the ranking.
 */

import { modelKey } from "@/lib/providers/catalog";
import type { EvidenceRow, EvidenceSource } from "@/lib/store/store";
import type { EvidenceSummary, ModelInfo, TaskType } from "./types";

const PRIOR_STRENGTH = 6;
const TIER_ESTIMATE = { 1: 0.6, 2: 0.7, 3: 0.8 } as const;
/** A judge model's opinion counts for half of a real check. */
const SOURCE_WEIGHT: Record<EvidenceSource, number> = {
  check: 1,
  feedback: 1,
  judge: 0.5,
};

interface Tally {
  trials: number;
  passes: number;
  weightedTrials: number;
  weightedPasses: number;
}

export class EvidenceBook {
  private readonly tallies = new Map<string, Tally>();
  private readonly latency = new Map<string, { total: number; count: number }>();

  constructor(rows: EvidenceRow[]) {
    for (const row of rows) {
      const key = modelKey(row.provider, row.model);
      const id = `${row.taskType}|${key}`;
      const tally = this.tallies.get(id) ?? {
        trials: 0,
        passes: 0,
        weightedTrials: 0,
        weightedPasses: 0,
      };
      const weight = SOURCE_WEIGHT[row.source] ?? 0.5;
      tally.trials += row.trials;
      tally.passes += row.passes;
      tally.weightedTrials += row.trials * weight;
      tally.weightedPasses += row.passes * weight;
      this.tallies.set(id, tally);

      const latency = this.latency.get(key) ?? { total: 0, count: 0 };
      latency.total += row.latencyTotal;
      latency.count += row.trials;
      this.latency.set(key, latency);
    }
  }

  summary(model: ModelInfo, taskType: TaskType): EvidenceSummary {
    const key = modelKey(model.provider, model.id);
    const tally = this.tallies.get(`${taskType}|${key}`);
    const latency = this.latency.get(key);
    const prior = TIER_ESTIMATE[model.tier];
    return {
      trials: tally?.trials ?? 0,
      passes: tally?.passes ?? 0,
      estimate:
        (prior * PRIOR_STRENGTH + (tally?.weightedPasses ?? 0)) /
        (PRIOR_STRENGTH + (tally?.weightedTrials ?? 0)),
      avgLatencyMs: latency?.count
        ? Math.round(latency.total / latency.count)
        : null,
    };
  }
}
