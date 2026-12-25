/**
 * Quota ledger: how much free allowance each model has left.
 *
 * Published limits come from the catalog. Real limits are learned from
 * response headers (Groq) and rate-limit errors (Gemini) and take priority.
 */

import { PROVIDERS, modelKey } from "@/lib/providers/catalog";
import type { ModelState, UsageEntry, UsageTotals } from "@/lib/store/store";
import { usageKey } from "@/lib/store/store";
import type { ModelInfo, QuotaReset } from "./types";

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** Learned limits are trusted for a week, then re-learned. */
const OBSERVATION_TTL_MS = 7 * DAY_MS;

export interface QuotaStatus {
  limitToday: number | null;
  usedToday: number;
  remainingToday: number | null;
  /** 0 (empty) to 1 (untouched). Null when no daily limit is known. */
  headroom: number | null;
  minuteLimit: number | null;
  usedThisMinute: number;
  resetsAt: number | null;
  resetKind: QuotaReset;
  limitSource: "published" | "learned" | "unknown";
  /** Why the model cannot be used right now. */
  blocked: { reason: string; until: number | null } | null;
}

/** Models that share an allowance share a ledger entry. */
export function quotaKey(model: Pick<ModelInfo, "provider" | "id">): string {
  return PROVIDERS[model.provider].pooled
    ? `${model.provider}/*`
    : modelKey(model.provider, model.id);
}

function pacificMidnight(now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const read = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const elapsed =
    (read("hour") * 3600 + read("minute") * 60 + read("second")) * 1000;
  return Math.floor((now - elapsed) / 1000) * 1000;
}

export function dayStart(reset: QuotaReset, now: number): number {
  return reset === "pacific-midnight"
    ? pacificMidnight(now)
    : Math.floor(now / DAY_MS) * DAY_MS;
}

export function nextReset(reset: QuotaReset, now: number): number | null {
  if (reset === "none" || reset === "rolling") return null;
  if (reset === "utc-midnight") return dayStart(reset, now) + DAY_MS;
  // Noon tomorrow avoids landing in the wrong day when clocks change.
  return pacificMidnight(pacificMidnight(now) + 1.5 * DAY_MS);
}

export function usageEntries(
  model: ModelInfo,
  usage: { requests?: number; inputTokens?: number; outputTokens?: number },
  now = Date.now(),
): UsageEntry[] {
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  const units = model.unitsPer1M
    ? (input * model.unitsPer1M.input + output * model.unitsPer1M.output) / 1e6
    : 0;
  const bucket = `model:${quotaKey(model)}`;
  const shared = { requests: usage.requests ?? 0, tokens: input + output, units };
  return [
    {
      bucket: `${bucket}|day`,
      windowStart: dayStart(PROVIDERS[model.provider].reset, now),
      ...shared,
    },
    {
      bucket: `${bucket}|minute`,
      windowStart: Math.floor(now / MINUTE_MS) * MINUTE_MS,
      ...shared,
    },
  ];
}

export function quotaStatus(
  model: ModelInfo,
  usage: Map<string, UsageTotals>,
  states: Map<string, ModelState>,
  options: { now?: number; estimatedTokens?: number } = {},
): QuotaStatus {
  const now = options.now ?? Date.now();
  const need = options.estimatedTokens ?? 0;
  const info = PROVIDERS[model.provider];
  const key = quotaKey(model);
  const empty = { requests: 0, tokens: 0, units: 0 };
  const minuteStart = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  const day =
    usage.get(usageKey(`model:${key}|day`, dayStart(info.reset, now))) ?? empty;
  const minute = usage.get(usageKey(`model:${key}|minute`, minuteStart)) ?? empty;

  const state = states.get(key);
  const learned =
    state?.dailyLimit && state.observedAt && now - state.observedAt < OBSERVATION_TTL_MS
      ? state
      : null;
  const limitToday = learned?.dailyLimit ?? model.limits.rpd ?? null;

  let remainingToday: number | null = null;
  if (limitToday !== null) {
    if (info.reset === "rolling" && learned?.remaining != null) {
      // A rolling allowance refills continuously over 24 hours.
      const refilled = ((now - learned.observedAt!) / DAY_MS) * limitToday;
      remainingToday = Math.min(limitToday, Math.floor(learned.remaining + refilled));
    } else {
      remainingToday = Math.max(0, limitToday - day.requests);
    }
  }

  const fractions: number[] = [];
  if (limitToday !== null && remainingToday !== null) {
    fractions.push(remainingToday / limitToday);
  }
  if (model.limits.tpd) fractions.push(1 - day.tokens / model.limits.tpd);
  if (model.limits.unitsPerDay) {
    fractions.push(1 - day.units / model.limits.unitsPerDay);
  }
  const headroom = fractions.length
    ? Math.max(0, Math.min(1, ...fractions))
    : null;

  const resetsAt = nextReset(info.reset, now);
  const minuteEnd = minuteStart + MINUTE_MS;
  const blocks = [state, states.get(`${model.provider}/*`), states.get(modelKey(model.provider, model.id))];
  const blockedState = blocks.find((entry) => (entry?.blockedUntil ?? 0) > now);

  let blocked: QuotaStatus["blocked"] = null;
  if (blockedState) {
    blocked = {
      reason: blockedState.blockReason ?? "Temporarily unavailable",
      until: blockedState.blockedUntil,
    };
  } else if (headroom === 0) {
    blocked = { reason: "Free quota for today is used up", until: resetsAt };
  } else if (model.limits.rpm && minute.requests >= model.limits.rpm) {
    blocked = {
      reason: `At its limit of ${model.limits.rpm} requests a minute`,
      until: minuteEnd,
    };
  } else if (model.limits.tpm && need > model.limits.tpm) {
    blocked = {
      reason: `Request is larger than its ${model.limits.tpm.toLocaleString("en-US")} tokens-a-minute limit`,
      until: null,
    };
  } else if (model.limits.tpm && minute.tokens + need > model.limits.tpm) {
    blocked = { reason: "At its tokens-a-minute limit", until: minuteEnd };
  }

  return {
    limitToday,
    usedToday: day.requests,
    remainingToday,
    headroom,
    minuteLimit: model.limits.rpm ?? null,
    usedThisMinute: minute.requests,
    resetsAt,
    resetKind: info.reset,
    limitSource: learned ? "learned" : limitToday !== null || model.limits.unitsPerDay ? "published" : "unknown",
    blocked,
  };
}
