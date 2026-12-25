import { viewerRoute } from "@/lib/api/http";
import { getStore } from "@/lib/store";

const DAYS = { "24h": 1, "7d": 7, "30d": 30 } as const;
const HOUR_MS = 3_600_000;

function percentile(values: number[], share: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

async function stats(period: keyof typeof DAYS) {
  const store = await getStore();
  const step = period === "24h" ? HOUR_MS : 24 * HOUR_MS;
  const buckets = period === "24h" ? 24 : DAYS[period];
  const first = Math.floor(Date.now() / step) * step - (buckets - 1) * step;
  const rows = await store.statRows(first);
  const answered = rows.filter((row) => row.status !== "error");
  const checked = answered.filter((row) => row.verification !== "unchecked");

  const series = Array.from({ length: buckets }, (_, index) => ({
    start: first + index * step,
    answered: 0,
    failed: 0,
  }));
  for (const row of rows) {
    const bucket = series[Math.floor((row.createdAt - first) / step)];
    if (!bucket) continue;
    if (row.status === "error") bucket.failed++;
    else bucket.answered++;
  }

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (row.provider === "none") continue;
    const key = `${row.provider}/${row.model}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const byModel = [...groups.values()]
    .map((group) => {
      const good = group.filter((row) => row.status !== "error");
      const tested = good.filter((row) => row.verification !== "unchecked");
      return {
        provider: group[0].provider,
        model: group[0].model,
        requests: group.length,
        p50: percentile(good.map((row) => row.latencyMs), 0.5),
        p95: percentile(good.map((row) => row.latencyMs), 0.95),
        checked: tested.length,
        passed: tested.filter((row) => row.verification === "passed").length,
      };
    })
    .sort((a, b) => b.requests - a.requests);

  return {
    period,
    step,
    requests: rows.length,
    answered: answered.length,
    tokens: answered.reduce((sum, row) => sum + row.tokens, 0),
    p50: percentile(answered.map((row) => row.latencyMs), 0.5),
    p95: percentile(answered.map((row) => row.latencyMs), 0.95),
    fallbacks: answered.filter((row) => row.status === "fallback").length,
    checked: checked.length,
    passed: checked.filter((row) => row.verification === "passed").length,
    series,
    byModel,
  };
}

export type Stats = Awaited<ReturnType<typeof stats>>;

export const GET = viewerRoute(async (request) => {
  const period = new URL(request.url).searchParams.get("period") ?? "7d";
  return Response.json(await stats(period in DAYS ? (period as keyof typeof DAYS) : "7d"));
});
