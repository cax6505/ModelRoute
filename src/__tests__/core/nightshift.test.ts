import { afterEach, describe, expect, it, vi } from "vitest";
import { LEARN_SETTING } from "@/lib/core/gateway";
import { planTrials, providersDue, runNightShift, spareCalls } from "@/lib/core/nightshift";
import { CATALOG } from "@/lib/providers/catalog";
import { providerRegistry } from "@/lib/providers/registry";
import { usageEntries } from "@/lib/core/quota";
import { setStore, usageKey, type Sample } from "@/lib/store";
import { FakeProvider, setup } from "../helpers/fakes";
import type { TaskType } from "@/lib/core/types";

const sample = (id: string, taskType: TaskType, prompt = "Summarize in 2 bullet points"): Sample => ({
  id,
  createdAt: Date.now(),
  taskType,
  messages: [{ role: "user", content: prompt }],
  verify: { mode: "auto" },
});
const groq = CATALOG.find((model) => model.id === "openai/gpt-oss-120b")!;

afterEach(() => {
  providerRegistry.override(null);
  setStore(null);
});

describe("planning", () => {
  it("runs each provider just before its own reset", () => {
    const hour = 3_600_000;
    expect(providersDue(Date.UTC(2026, 11, 25, 23, 30), hour)).toEqual(expect.arrayContaining(["groq", "openrouter", "cloudflare"]));
    expect(providersDue(Date.UTC(2026, 11, 25, 23, 30), hour)).not.toContain("gemini");
    expect(providersDue(Date.UTC(2026, 11, 26, 7, 30), hour)).toEqual(["gemini"]);
    expect(providersDue(Date.UTC(2026, 11, 25, 15), hour)).toEqual([]);
  });

  it("always leaves a fifth of the daily quota for the owner", () => {
    const now = Date.now();
    const usageOf = (requests: number) => {
      const day = usageEntries(groq, {}, now)[0];
      return new Map([[usageKey(day.bucket, day.windowStart), { requests, tokens: 0, units: 0 }]]);
    };
    expect(spareCalls(groq, { usage: usageOf(0), states: new Map() }, now)).toBe(12);
    expect(spareCalls(groq, { usage: usageOf(75), states: new Map() }, now)).toBe(5);
    expect(spareCalls(groq, { usage: usageOf(80), states: new Map() }, now)).toBe(0);
  });

  it("spreads trials over tasks and skips finished ones", () => {
    const samples = [sample("a", "summarization"), sample("b", "summarization"), sample("c", "reasoning")];
    const done = new Set([`a|groq/${groq.id}`]);
    expect(planTrials(samples, groq, done, 2).map((item) => item.id)).toEqual(["b", "c"]);
  });
});

describe("runNightShift", () => {
  it("does nothing until it is switched on", async () => {
    await setup([new FakeProvider("ovh", {})]);
    expect((await runNightShift({ trigger: "manual", budgetMs: 1000 })).started).toBe(false);
  });

  it("scores by checks first and by an outside judge otherwise", async () => {
    const bullets = "- a\n- b";
    const cloudflare = CATALOG.filter((model) => model.provider === "cloudflare");
    const judgeReplies = Object.fromEntries(
      cloudflare.map((model) => [
        model.id,
        (request: { messages: { content: unknown }[] }) =>
          String(request.messages[0].content).startsWith("You grade") ? '{"score": 5}' : bullets,
      ]),
    );
    const store = await setup([new FakeProvider("nvidia", { "moonshotai/kimi-k3.1-pro": bullets }), new FakeProvider("cloudflare", judgeReplies)]);
    await store.setSetting(LEARN_SETTING, "on");
    await store.addSample(sample("a", "summarization"), 10);
    await store.addSample(sample("b", "general", "Say something kind"), 10);
    const { started, summary } = await runNightShift({ trigger: "manual", budgetMs: 30_000, gapMs: 0, providers: ["nvidia"] });
    expect(started).toBe(true);
    expect(summary!.calls).toBe(8);
    expect(summary!.judged).toBe(4);
    const rows = await store.listEvidence();
    const sources = (task: TaskType) => new Set(rows.filter((row) => row.taskType === task).map((row) => row.source));
    expect(sources("summarization")).toEqual(new Set(["check"]));
    expect(sources("general")).toEqual(new Set(["judge"]));
    expect((await store.listTrials()).size).toBe(8);
    expect(await store.listRuns()).toHaveLength(1);
    // The lock is released, so another run can start.
    expect((await runNightShift({ trigger: "manual", budgetMs: 1000, providers: ["nvidia"] })).started).toBe(true);
  });

  it("never spends the owner's share of a pooled allowance", async () => {
    const openrouter = new FakeProvider("openrouter", {});
    const store = await setup([openrouter]);
    await store.setSetting(LEARN_SETTING, "on");
    for (const id of ["a", "b", "c"]) await store.addSample(sample(id, "summarization"), 10);
    const [model] = await providerRegistry.availableModels();
    await store.addUsage(usageEntries(model, { requests: 38 }));
    await runNightShift({ trigger: "manual", budgetMs: 30_000, gapMs: 0, providers: ["openrouter"] });
    // 50 a day, 10 kept, 38 used.
    expect(openrouter.calls).toHaveLength(2);
    expect(new Set(openrouter.calls.map((call) => call.model)).size).toBe(2);
  });

  it("stops as soon as it is switched off", async () => {
    const nvidia = new FakeProvider("nvidia", {});
    const store = await setup([nvidia]);
    await store.setSetting(LEARN_SETTING, "on");
    for (const id of ["a", "b", "c", "d"]) await store.addSample(sample(id, "summarization"), 10);
    const addTrial = store.addTrial.bind(store);
    vi.spyOn(store, "addTrial").mockImplementation(async (...args) => {
      await store.setSetting(LEARN_SETTING, "off");
      return addTrial(...args);
    });
    await runNightShift({ trigger: "manual", budgetMs: 30_000, gapMs: 20, providers: ["nvidia"] });
    // At most the first call each model already had in progress.
    expect(nvidia.calls.length).toBeLessThanOrEqual(new Set(nvidia.calls.map((call) => call.model)).size);
  });
});
