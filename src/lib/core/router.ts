/**
 * Ranks every free model for one request. Pure: all state is passed in, so
 * the policy preview and the tests use exactly the code that serves traffic.
 */

import { modelKey, PROVIDERS } from "@/lib/providers/catalog";
import type { ModelState, UsageTotals } from "@/lib/store/store";
import type { EvidenceBook } from "./evidence";
import { quotaStatus } from "./quota";
import type {
  ClassificationResult,
  ModelInfo,
  Policy,
  PriorityMode,
  ProviderName,
  RankedCandidate,
  RoutingDecision,
  SkippedCandidate,
} from "./types";

export interface RankInput {
  classification: ClassificationResult;
  priority: PriorityMode;
  models: ModelInfo[];
  evidence: EvidenceBook;
  usage: Map<string, UsageTotals>;
  states: Map<string, ModelState>;
  policies?: Policy[];
  estimatedTokens?: number;
  needsTools?: boolean;
  /** Provider circuit is open. */
  isProviderDown?: (provider: ProviderName) => boolean;
  /** "provider/model" when the caller asked for one model by name. */
  pinned?: string;
  now?: number;
}

/** 1 at zero latency, 0.5 at 3 seconds, falling towards 0. */
const speedScore = (latencyMs: number) => 3000 / (3000 + latencyMs);

export function rankModels(input: RankInput): RoutingDecision {
  const { classification, priority, evidence } = input;
  const { taskType } = classification;
  const policy = input.pinned
    ? undefined
    : input.policies?.find(
        (item) =>
          item.taskType === taskType &&
          item.priority === priority &&
          item.candidates.length > 0,
      );
  const weights = new Map(
    policy?.candidates.map((candidate) => [
      modelKey(candidate.provider, candidate.model),
      candidate.weight,
    ]),
  );

  const ranked: RankedCandidate[] = [];
  const skipped: SkippedCandidate[] = [];

  for (const model of input.models) {
    const key = modelKey(model.provider, model.id);
    if (input.pinned && key !== input.pinned) continue;
    if (policy && !weights.has(key)) continue;

    const quota = quotaStatus(model, input.usage, input.states, {
      now: input.now,
      estimatedTokens: input.estimatedTokens,
    });
    const skip = (reason: string) =>
      skipped.push({ provider: model.provider, model: model.id, reason });

    if (input.needsTools && !model.tools) {
      skip("Does not support tool calls");
      continue;
    }
    if ((input.estimatedTokens ?? 0) > model.contextWindow) {
      skip("Request is longer than its context window");
      continue;
    }
    if (input.isProviderDown?.(model.provider)) {
      skip(`${PROVIDERS[model.provider].label} is failing; retrying shortly`);
      continue;
    }
    if (quota.blocked) {
      skip(quota.blocked.reason);
      continue;
    }

    const summary = evidence.summary(model, taskType);
    const speed = speedScore(summary.avgLatencyMs ?? model.typicalLatencyMs);
    const headroom = quota.headroom ?? 0.5;
    let score: number;
    if (policy) {
      score = weights.get(key) ?? 0;
    } else if (priority === "fast") {
      score = summary.estimate * 0.4 + speed * 0.6;
    } else if (priority === "cheap") {
      score = summary.estimate * 0.4 + headroom * 0.45 + speed * 0.15;
    } else {
      score = summary.estimate * 0.9 + speed * 0.1;
    }
    // Keep the last tenth of a daily quota for when nothing else is left.
    if (!policy && headroom < 0.1) score -= 0.15;

    ranked.push({
      provider: model.provider,
      model: model.id,
      name: model.name,
      score: Math.round(score * 1000) / 1000,
      evidence: summary,
      remainingToday: quota.remainingToday,
    });
  }

  for (const [key] of weights) {
    if (!input.models.some((model) => modelKey(model.provider, model.id) === key)) {
      const slash = key.indexOf("/");
      skipped.push({
        provider: key.slice(0, slash) as ProviderName,
        model: key.slice(slash + 1),
        reason: "Not available: no key is set, or the provider retired it",
      });
    }
  }

  ranked.sort((a, b) => b.score - a.score);
  const ordered = policy ? ranked : spreadProviders(ranked);
  const mode = input.pinned ? "pinned" : policy ? "policy" : "evidence";

  return {
    taskType,
    classifierMode: classification.method,
    classifierConfidence: classification.confidence,
    priority,
    mode,
    reason: explain(ordered, taskType, priority, mode),
    ranked: ordered,
    skipped,
  };
}

/** Make sure the backup is not on the same provider when scores are close. */
function spreadProviders(ranked: RankedCandidate[]): RankedCandidate[] {
  const remaining = [...ranked];
  const ordered: RankedCandidate[] = [];
  const used = new Map<string, number>();
  while (remaining.length) {
    let best = 0;
    let bestScore = -Infinity;
    remaining.forEach((candidate, index) => {
      const score = candidate.score - 0.05 * (used.get(candidate.provider) ?? 0);
      if (score > bestScore) {
        best = index;
        bestScore = score;
      }
    });
    const [picked] = remaining.splice(best, 1);
    used.set(picked.provider, (used.get(picked.provider) ?? 0) + 1);
    ordered.push(picked);
  }
  return ordered;
}

const describeRecord = (candidate: RankedCandidate) =>
  `${candidate.evidence.passes} of ${candidate.evidence.trials}`;

export function explain(
  ranked: RankedCandidate[],
  taskType: string,
  priority: PriorityMode,
  mode: RoutingDecision["mode"],
): string {
  const [first, second] = ranked;
  const task = taskType.replace(/_/g, " ");
  if (!first) return "No free model can take this request right now.";
  if (mode === "pinned") return `You asked for ${first.name} by name.`;
  if (mode === "policy") {
    return `${first.name} is first in your ${task} policy.`;
  }
  const subject = `${first.name} on ${PROVIDERS[first.provider].label}`;
  if (first.evidence.trials > 0) {
    const goal =
      priority === "fast"
        ? "the best mix of speed and results"
        : priority === "cheap"
          ? "the best mix of spare quota and results"
          : "the best record";
    let text = `${subject} has ${goal}: it passed ${describeRecord(first)} of your ${task} checks in the last 30 days.`;
    if (second?.evidence.trials) {
      text += ` The runner-up, ${second.name}, passed ${describeRecord(second)}.`;
    }
    return text;
  }
  const basis =
    priority === "fast"
      ? "its typical speed"
      : priority === "cheap"
        ? "its spare quota"
        : "its size";
  return `${subject} was picked on ${basis}. There are no ${task} results for it yet.`;
}
