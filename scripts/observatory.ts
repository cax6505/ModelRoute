/**
 * Runs the fixed test set against every free model it can reach and appends
 * the result to public/data/observatory.json.
 *
 *   npm run observatory
 *   npm run observatory -- --providers=groq,ovh --tests=3 --dry-run
 *
 * A run limited to some providers updates those providers in the latest run
 * when that run is less than a day old.
 *
 * Provider keys come from the environment. OVHcloud needs none.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { ProviderError, type ModelInfo } from "../src/lib/core/types";
import { PROVIDERS, modelKey } from "../src/lib/providers/catalog";
import { providerRegistry } from "../src/lib/providers/registry";
import {
  KEEP_RUNS,
  median,
  tally,
  type ObservatoryData,
  type ObservatoryResult,
} from "../src/lib/observatory/report";
import { SET_VERSION, TESTS } from "../src/lib/observatory/tests";

const FILE = new URL("../public/data/observatory.json", import.meta.url);
const option = (name: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = option("providers")?.split(",");
const tests = TESTS.slice(0, Number(option("tests")) || TESTS.length);
const dryRun = process.argv.includes("--dry-run");
/** Stop well inside the workflow's own limit, so results are always saved. */
const deadline = Date.now() + (Number(option("minutes")) || 25) * 60_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function ask(model: ModelInfo, prompt: string) {
  const client = providerRegistry.getProvider(model.provider)!;
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.complete({
        model: model.id,
        messages: [{ role: "user", content: prompt }],
        temperature: 0,
        maxTokens: 6_000,
        timeoutMs: 90_000,
      });
    } catch (error) {
      const known = error instanceof ProviderError ? error : null;
      const pause = Math.max(known?.retryAfterMs ?? 0, 15_000 * (attempt + 1));
      const worthRetrying = known && ["rate_limited", "unavailable", "timeout"].includes(known.kind);
      if (!worthRetrying || attempt >= 2 || pause > 120_000 || Date.now() + pause > deadline) throw error;
      await wait(pause);
    }
  }
}

async function measure(model: ModelInfo): Promise<ObservatoryResult> {
  const outcomes: ObservatoryResult["tests"] = {};
  const times: number[] = [];
  const gap = 60_000 / (model.limits.rpm ? Math.min(model.limits.rpm, 20) : 8) + 500;
  let misses = 0;
  for (const [index, test] of tests.entries()) {
    outcomes[test.id] = null;
    // Three misses in a row: the model is down or out of quota for today.
    if (misses >= 3 || Date.now() > deadline) continue;
    if (index) await wait(gap);
    try {
      const reply = await ask(model, test.prompt);
      outcomes[test.id] = await test.check(reply.content);
      times.push(reply.latencyMs);
      misses = 0;
    } catch (error) {
      misses++;
      console.log(`  ${modelKey(model.provider, model.id)} ${test.id}: ${(error as Error).message.slice(0, 160)}`);
    }
  }
  const result = { provider: model.provider, model: model.id, name: model.name, tests: outcomes, medianMs: median(times) };
  const { passed, answered } = tally(result);
  console.log(`${modelKey(model.provider, model.id)}: passed ${passed} of ${answered}, median ${result.medianMs ?? "-"} ms`);
  return result;
}

async function main() {
  const models = (await providerRegistry.availableModels()).filter(
    (model) =>
      // The free router is a different model each time, so it cannot be tracked.
      model.id !== "openrouter/free" && !model.discovered && (!only || only.includes(model.provider)),
  );
  if (!models.length) {
    console.error("No models to test. Set at least one provider key.");
    process.exit(1);
  }
  console.log(`Testing ${models.length} models with ${tests.length} prompts each.`);

  const startedAt = Date.now();
  // Models with their own allowance run side by side; shared ones take turns.
  const lanes = new Map<string, ModelInfo[]>();
  for (const model of models) {
    const lane = PROVIDERS[model.provider].pooled ? model.provider : modelKey(model.provider, model.id);
    lanes.set(lane, [...(lanes.get(lane) ?? []), model]);
  }
  const results = (
    await Promise.all(
      [...lanes.values()].map(async (lane) => {
        const done: ObservatoryResult[] = [];
        for (const model of lane) done.push(await measure(model));
        return done;
      }),
    )
  ).flat();

  const measured = results.filter((result) => tally(result).answered > 0);
  if (!measured.length) {
    console.error("No model answered, so nothing was saved.");
    process.exit(1);
  }
  if (dryRun || tests.length < TESTS.length) {
    console.log("Not saved: this was a dry run or a partial test set.");
    return;
  }
  const data = JSON.parse(readFileSync(FILE, "utf8")) as ObservatoryData;
  const latest = data.runs.at(-1);
  if (only && latest?.setVersion === SET_VERSION && startedAt - latest.finishedAt < 86_400_000) {
    const fresh = new Set(measured.map((result) => modelKey(result.provider, result.model)));
    measured.unshift(
      ...latest.results.filter((result) => !fresh.has(modelKey(result.provider, result.model))),
    );
    data.runs.pop();
  }
  data.runs = [
    ...data.runs,
    { setVersion: SET_VERSION, startedAt, finishedAt: Date.now(), results: measured },
  ].slice(-KEEP_RUNS);
  writeFileSync(FILE, `${JSON.stringify(data)}\n`);
  console.log(`Saved ${measured.length} models to public/data/observatory.json.`);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
