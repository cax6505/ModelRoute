import { describe, expect, it, vi } from "vitest";
import { CircuitBreakerManager } from "@/lib/core/circuit-breaker";
import { classifyWithRules } from "@/lib/core/classifier";
import { EvidenceBook } from "@/lib/core/evidence";
import { rankModels, type RankInput } from "@/lib/core/router";
import type { ModelInfo, PriorityMode, TaskType } from "@/lib/core/types";
import { CATALOG } from "@/lib/providers/catalog";
import { usageEntries } from "@/lib/core/quota";
import { usageKey, type EvidenceRow } from "@/lib/store/store";

const pick = (provider: string, id: string) =>
  CATALOG.find((model) => model.provider === provider && model.id === id)!;
const big = pick("groq", "openai/gpt-oss-120b");
const small = pick("groq", "openai/gpt-oss-20b");
const gemini = pick("gemini", "gemini-3.8-flash");
const ovh = pick("ovh", "Qwen3.8-27B");

const rows = (model: ModelInfo, passes: number, trials: number, taskType: TaskType = "summarization"): EvidenceRow => ({
  taskType,
  provider: model.provider,
  model: model.id,
  source: "check",
  trials,
  passes,
  latencyTotal: trials * 1000,
});

const rank = (overrides: Partial<RankInput> = {}) =>
  rankModels({
    classification: { taskType: "summarization", confidence: 0.9, method: "rules" },
    priority: "quality",
    models: [big, small, gemini, ovh],
    evidence: new EvidenceBook([]),
    usage: new Map(),
    states: new Map(),
    ...overrides,
  });

describe("rankModels", () => {
  it("prefers larger models before there is any evidence, and says so", () => {
    const decision = rank();
    expect(decision.ranked[0].model).toBe(big.id);
    expect(decision.reason).toContain("no summarization results for it yet");
  });

  it("lets evidence overturn the starting order", () => {
    const decision = rank({
      evidence: new EvidenceBook([rows(small, 46, 50), rows(big, 20, 50)]),
    });
    expect(decision.ranked[0].model).toBe(small.id);
    expect(decision.reason).toContain("passed 46 of 50 of your summarization checks");
  });

  it("does not let one lucky pass take over", () => {
    const decision = rank({ evidence: new EvidenceBook([rows(small, 1, 1)]) });
    expect(decision.ranked[0].model).toBe(big.id);
  });

  it("only uses evidence from the same task", () => {
    const decision = rank({
      evidence: new EvidenceBook([rows(small, 50, 50, "translation"), rows(big, 0, 0)]),
    });
    expect(decision.ranked[0].model).toBe(big.id);
  });

  it("counts judge scores at half weight", () => {
    const judged = new EvidenceBook([{ ...rows(small, 10, 10), source: "judge" }]);
    const checked = new EvidenceBook([rows(small, 10, 10)]);
    expect(judged.summary(small, "summarization").estimate).toBeLessThan(
      checked.summary(small, "summarization").estimate,
    );
  });

  it("puts the fallback on another provider when scores are close", () => {
    const decision = rank({ models: [big, pick("groq", "qwen/qwen3.8-27b"), pick("cloudflare", "@cf/openai/gpt-oss-120b")] });
    expect(decision.ranked[0].provider).not.toBe(decision.ranked[1].provider);
  });

  it("orders by speed for fast and by spare quota for cheap", () => {
    expect(rank({ priority: "fast" }).ranked[0].provider).toBe("groq");
    const now = Date.now();
    const usage = new Map(
      usageEntries(big, { requests: 90 }, now)
        .filter((entry) => entry.bucket.endsWith("|day"))
        .map((entry) => [
          usageKey(entry.bucket, entry.windowStart),
          { requests: 90, tokens: 0, units: 0 },
        ]),
    );
    expect(rank({ priority: "cheap", usage, now }).ranked[0].model).toBe(small.id);
  });

  it("skips models that cannot take the request, with a reason", () => {
    const noTools = { ...gemini, tools: false };
    const decision = rank({
      models: [big, noTools, ovh],
      needsTools: true,
      estimatedTokens: 40_000,
    });
    expect(decision.ranked).toHaveLength(0);
    expect(decision.skipped.map((item) => item.reason).join("|")).toMatch(
      /tokens-a-minute.*tool calls.*context window/,
    );
  });

  it("skips providers whose circuit is open", () => {
    const decision = rank({ isProviderDown: (provider) => provider === "groq" });
    expect(decision.ranked.every((item) => item.provider !== "groq")).toBe(true);
  });

  it("follows a saved policy exactly and reports missing models", () => {
    const decision = rank({
      policies: [
        {
          taskType: "summarization",
          priority: "quality",
          candidates: [
            { provider: "groq", model: small.id, weight: 1 },
            { provider: "gemini", model: gemini.id, weight: 9 },
            { provider: "openrouter", model: "gone:free", weight: 5 },
          ],
        },
      ],
      evidence: new EvidenceBook([rows(small, 50, 50)]),
    });
    expect(decision.mode).toBe("policy");
    expect(decision.ranked.map((item) => item.model)).toEqual([gemini.id, small.id]);
    expect(decision.skipped[0].model).toBe("gone:free");
  });

  it("uses only the pinned model", () => {
    const decision = rank({ pinned: "ovh/Qwen3.8-27B" });
    expect(decision.ranked).toHaveLength(1);
    expect(decision.mode).toBe("pinned");
  });

  it("handles every task and priority", () => {
    for (const priority of ["quality", "fast", "cheap"] as PriorityMode[]) {
      expect(rank({ priority }).ranked).toHaveLength(4);
    }
  });
});

describe("classifyWithRules", () => {
  it.each<[string, TaskType]>([
    ["Write a Python function that checks if a number is prime", "code_generation"],
    ["Write a Python script to extract all email addresses", "code_generation"],
    ["Convert this function to TypeScript", "code_generation"],
    ["Write a script that lists every table in the log database", "code_generation"],
    ["Create a function to find the order total", "code_generation"],
    ["Translate this notice into French", "translation"],
    ["Say good morning in Japanese", "translation"],
    ["Write a short story about a lighthouse", "creative_writing"],
    ["Extract all emails from this text", "extraction"],
    ["Summarize this article in three points", "summarization"],
    ["What is the capital of France?", "simple_qa"],
    ["Help me decide what to do about this", "general"],
  ])("%s → %s", (prompt, expected) => {
    expect(classifyWithRules(prompt).taskType).toBe(expected);
  });

  it("keeps confidence between 0 and 1, and low when nothing matches", () => {
    const { confidence } = classifyWithRules("hello there friend");
    expect(confidence).toBeGreaterThanOrEqual(0);
    expect(confidence).toBeLessThanOrEqual(0.5);
  });
});

describe("CircuitBreakerManager", () => {
  const breaker = () =>
    new CircuitBreakerManager({ failureThreshold: 3, rollingWindowMs: 5000, cooldownMs: 1000 });
  const trip = (manager: CircuitBreakerManager) => {
    for (let i = 0; i < 3; i++) manager.recordFailure("groq");
  };

  it("opens after repeated failures and leaves other providers alone", () => {
    const manager = breaker();
    trip(manager);
    expect(manager.isAvailable("groq")).toBe(false);
    expect(manager.isAvailable("gemini")).toBe(true);
  });

  it("allows one probe after the cooldown, then closes on success", () => {
    vi.useFakeTimers();
    try {
      const manager = breaker();
      trip(manager);
      vi.advanceTimersByTime(1100);
      expect(manager.isAvailable("groq")).toBe(true);
      expect(manager.isAvailable("groq")).toBe(false);
      manager.recordSuccess("groq");
      expect(manager.getStatus("groq").state).toBe("CLOSED");
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the probe back when a request is cancelled", () => {
    vi.useFakeTimers();
    try {
      const manager = breaker();
      trip(manager);
      vi.advanceTimersByTime(1100);
      expect(manager.isAvailable("groq")).toBe(true);
      manager.release("groq");
      expect(manager.isAvailable("groq")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
