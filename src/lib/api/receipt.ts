import type { GatewayResult, GatewayStream } from "@/lib/core/gateway";
import type { RoutingDecision } from "@/lib/core/types";
import { PROVIDERS } from "@/lib/providers/catalog";

/**
 * The routing receipt returned with every answer: what was chosen, on what
 * evidence, what else was tried, and which checks the answer passed.
 */
function decisionFields(
  decision: RoutingDecision,
  answered: Pick<GatewayStream, "provider" | "model" | "modelName">,
) {
  const first = decision.ranked[0];
  const usedBackup =
    first && (first.provider !== answered.provider || first.model !== answered.model);
  return {
    taskType: decision.taskType,
    classifierMode: decision.classifierMode,
    classifierConfidence: decision.classifierConfidence,
    priority: decision.priority,
    mode: decision.mode,
    reason: usedBackup
      ? `${first.name} on ${PROVIDERS[first.provider].label} was first choice but did not work out, so ${answered.modelName} on ${PROVIDERS[answered.provider].label} answered.`
      : decision.reason,
    candidates: decision.ranked.slice(0, 5),
    skipped: decision.skipped,
    fallbacksConsidered: decision.ranked.slice(1, 6).map((candidate) => ({
      provider: candidate.provider,
      model: candidate.model,
      reason: `Score ${candidate.score}`,
    })),
  };
}

export function openingReceipt(stream: GatewayStream) {
  return {
    id: stream.id,
    ...decisionFields(stream.decision, stream),
    provider: stream.provider,
    model: stream.model,
    modelName: stream.modelName,
    attempts: stream.attempts,
  };
}

export function fullReceipt(result: GatewayResult) {
  return {
    id: result.id,
    ...decisionFields(result.decision, result),
    provider: result.provider,
    model: result.model,
    modelName: result.modelName,
    attempts: result.attempts,
    verification: result.verification,
    latencyMs: result.latencyMs,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    estimatedCostUsd: 0,
    executionStatus: result.status,
  };
}

export type OpeningReceipt = ReturnType<typeof openingReceipt>;
export type Receipt = ReturnType<typeof fullReceipt>;
