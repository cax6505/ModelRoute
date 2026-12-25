import { describe, expect, it } from "vitest";
import { dayStart, nextReset, quotaKey, quotaStatus, usageEntries } from "@/lib/core/quota";
import { CATALOG } from "@/lib/providers/catalog";
import { usageKey, type ModelState, type UsageTotals } from "@/lib/store/store";
import type { ModelInfo } from "@/lib/core/types";

const find = (provider: string) => CATALOG.find((model) => model.provider === provider)!;
const now = Date.UTC(2026, 11, 25, 18, 0, 30);

const used = (model: ModelInfo, totals: Partial<UsageTotals>, kind: "day" | "minute") => {
  const entry = usageEntries(model, {}, now).find((item) => item.bucket.endsWith(kind))!;
  return new Map([
    [usageKey(entry.bucket, entry.windowStart), { requests: 0, tokens: 0, units: 0, ...totals }],
  ]);
};
const state = (key: string, fields: Partial<ModelState>) =>
  new Map([
    [key, { modelKey: key, blockedUntil: null, blockReason: null, dailyLimit: null, remaining: null, observedAt: null, ...fields }],
  ]);

describe("reset times", () => {
  it("uses midnight in California for Gemini, summer and winter", () => {
    expect(nextReset("pacific-midnight", now)).toBe(Date.UTC(2026, 11, 26, 8));
    expect(nextReset("pacific-midnight", Date.UTC(2026, 6, 1, 12))).toBe(Date.UTC(2026, 6, 2, 7));
    expect(dayStart("pacific-midnight", now)).toBe(Date.UTC(2026, 11, 25, 8));
  });

  it("copes with the days clocks change", () => {
    // 8 March 2026 is 23 hours long, 1 November 2026 is 25 hours long.
    expect(nextReset("pacific-midnight", Date.UTC(2026, 2, 8, 9))).toBe(Date.UTC(2026, 2, 9, 7));
    expect(nextReset("pacific-midnight", Date.UTC(2026, 10, 1, 8))).toBe(Date.UTC(2026, 10, 2, 8));
  });

  it("uses UTC midnight elsewhere", () => {
    expect(nextReset("utc-midnight", now)).toBe(Date.UTC(2026, 11, 26));
    expect(nextReset("none", now)).toBeNull();
  });
});

describe("quotaStatus", () => {
  const groq = find("groq");

  it("subtracts today's use from the published limit", () => {
    const status = quotaStatus(groq, used(groq, { requests: 30 }, "day"), new Map(), { now });
    expect(status.remainingToday).toBe(70);
    expect(status.limitSource).toBe("published");
  });

  it("prefers what the provider reported and refills rolling limits over time", () => {
    const states = state(quotaKey(groq), { dailyLimit: 1000, remaining: 0, observedAt: now - 6 * 3_600_000 });
    const status = quotaStatus(groq, new Map(), states, { now });
    expect(status.limitToday).toBe(1000);
    expect(status.remainingToday).toBe(250);
    expect(status.limitSource).toBe("learned");
  });

  it("blocks at the per-minute limits", () => {
    expect(quotaStatus(groq, used(groq, { requests: 10 }, "minute"), new Map(), { now }).blocked?.reason).toMatch(/10 requests a minute/);
    expect(quotaStatus(groq, used(groq, { tokens: 7000 }, "minute"), new Map(), { now, estimatedTokens: 2000 }).blocked).not.toBeNull();
    expect(quotaStatus(groq, new Map(), new Map(), { now, estimatedTokens: 9000 }).blocked?.until).toBeNull();
  });

  it("shares one allowance across OpenRouter and counts Cloudflare neurons", () => {
    const router = CATALOG.filter((model) => model.provider === "openrouter");
    expect(quotaKey(router[0])).toBe(quotaKey(router[1]));
    const cloudflare = find("cloudflare");
    const [day] = usageEntries(cloudflare, { inputTokens: 100_000, outputTokens: 100_000 }, now);
    expect(day.units).toBeCloseTo(3181.8 + 6818.2, 0);
    expect(quotaStatus(cloudflare, used(cloudflare, { units: 10_000 }, "day"), new Map(), { now }).blocked).not.toBeNull();
  });

  it("applies provider-wide blocks to every model until they expire", () => {
    const states = state("groq/*", { blockedUntil: now + 1000, blockReason: "Key rejected" });
    expect(quotaStatus(groq, new Map(), states, { now }).blocked?.reason).toBe("Key rejected");
    expect(quotaStatus(groq, new Map(), states, { now: now + 2000 }).blocked).toBeNull();
  });
});
