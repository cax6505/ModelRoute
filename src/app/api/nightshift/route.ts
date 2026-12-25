import { ownerRoute, readBody } from "@/lib/api/http";
import { isServerless } from "@/lib/config/runtime";
import { LEARN_SETTING, loadRoutingState } from "@/lib/core/gateway";
import {
  providersDue,
  runNightShift,
  spareCalls,
  type NightShiftSummary,
} from "@/lib/core/nightshift";
import { nextReset } from "@/lib/core/quota";
import { TASK_TYPES } from "@/lib/core/types";
import { NightShiftActionSchema } from "@/lib/schemas";
import { getStore } from "@/lib/store";

export const maxDuration = 60;

async function status() {
  const store = await getStore();
  const [learn, samples, runs, state] = await Promise.all([
    store.getSetting(LEARN_SETTING),
    store.listSamples(),
    store.listRuns(),
    loadRoutingState(store),
  ]);
  const now = Date.now();
  const byTask = TASK_TYPES.map((taskType) => ({
    taskType,
    samples: samples.filter((sample) => sample.taskType === taskType).length,
  }));
  const matrix = state.models
    .map((model) => ({
      provider: model.provider,
      model: model.id,
      name: model.name,
      spare: spareCalls(model, state, now),
      results: Object.fromEntries(
        TASK_TYPES.map((taskType) => {
          const { trials, passes } = state.evidence.summary(model, taskType);
          return [taskType, { trials, passes }];
        }),
      ) as Record<(typeof TASK_TYPES)[number], { trials: number; passes: number }>,
    }))
    .sort((a, b) => total(b.results) - total(a.results));
  const resets = [nextReset("utc-midnight", now)!, nextReset("pacific-midnight", now)!];
  return {
    enabled: learn === "on",
    samples: samples.length,
    byTask,
    matrix,
    runs: runs.map((run) => ({ ...run, summary: run.summary as NightShiftSummary })),
    nextRunAt: Math.min(...resets) - 60 * 60_000 > now
      ? Math.min(...resets) - 60 * 60_000
      : Math.max(now, Math.min(...resets) - 60 * 60_000),
    dueNow: providersDue(now, 60 * 60_000),
    needsCron: isServerless() && !process.env.CRON_SECRET,
  };
}

const total = (results: Record<string, { trials: number }>) =>
  Object.values(results).reduce((sum, item) => sum + item.trials, 0);

export type NightShiftStatus = Awaited<ReturnType<typeof status>>;

export const GET = ownerRoute(async () => Response.json(await status()));

export const POST = ownerRoute(async (request) => {
  const { action } = await readBody(request, NightShiftActionSchema);
  const store = await getStore();
  let message: string | null = null;
  switch (action) {
    case "enable":
      await store.setSetting(LEARN_SETTING, "on");
      break;
    case "disable":
      await store.setSetting(LEARN_SETTING, "off");
      break;
    case "forget-prompts":
      await store.deleteSamples();
      break;
    case "reset-evidence":
      await store.clearEvidence();
      break;
    case "run": {
      // A short run now; the scheduled one is longer and paces itself.
      const run = await runNightShift({ trigger: "manual", budgetMs: 45_000, maxCalls: 30 });
      message = run.started
        ? run.summary!.note ||
          `Tested ${run.summary!.models} models with ${run.summary!.calls} calls.`
        : (run.reason ?? null);
      break;
    }
  }
  return Response.json({ ...(await status()), message });
});
