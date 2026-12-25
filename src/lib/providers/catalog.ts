/**
 * Free-model catalog.
 *
 * Every entry was checked against the provider's own documentation or API on
 * the date below. Only models that cost nothing belong here; `isFreeModel`
 * is enforced before every request, so a paid model can never be called.
 *
 * Tiers are starting estimates. Measured evidence replaces them over time.
 */

import type { ModelInfo, ProviderName, QuotaReset } from "@/lib/core/types";

export const CATALOG_CHECKED_ON = "2026-12-25";

export interface ProviderInfo {
  name: ProviderName;
  label: string;
  /** Environment variables needed; empty when the provider works without a key. */
  env: string[];
  keyUrl: string | null;
  limitsUrl: string;
  reset: QuotaReset;
  /** True when all of the provider's models draw on one shared allowance. */
  pooled: boolean;
  /** What the provider says about prompts sent on its free tier. */
  dataNote: string;
  note: string;
}

export const PROVIDERS: Record<ProviderName, ProviderInfo> = {
  ovh: {
    name: "ovh",
    label: "OVHcloud",
    env: [],
    keyUrl: null,
    limitsUrl:
      "https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-capabilities",
    reset: "none",
    pooled: false,
    dataNote: "Prompts are sent to OVHcloud without an account.",
    note: "Works with no key: one model, 2 requests a minute, answers up to 500 tokens.",
  },
  groq: {
    name: "groq",
    label: "Groq",
    env: ["GROQ_API_KEY"],
    keyUrl: "https://console.groq.com/keys",
    limitsUrl: "https://console.groq.com/docs/rate-limits",
    reset: "rolling",
    pooled: false,
    dataNote: "Groq says it does not retain inference requests by default.",
    note: "Very fast. Stays free while your account is on the Free plan.",
  },
  gemini: {
    name: "gemini",
    label: "Google Gemini",
    env: ["GEMINI_API_KEY"],
    keyUrl: "https://aistudio.google.com/apikey",
    limitsUrl: "https://aistudio.google.com/rate-limit",
    reset: "pacific-midnight",
    pooled: false,
    dataNote: "On the free tier, Google uses prompts to improve its products.",
    note: "Free only while billing is off for the key's project.",
  },
  openrouter: {
    name: "openrouter",
    label: "OpenRouter",
    env: ["OPENROUTER_API_KEY"],
    keyUrl: "https://openrouter.ai/settings/keys",
    limitsUrl: "https://openrouter.ai/docs/api-reference/limits",
    reset: "utc-midnight",
    pooled: true,
    dataNote: "Prompts go to whichever host serves the free model.",
    note: "50 free requests a day in total. New free models appear here automatically.",
  },
  cloudflare: {
    name: "cloudflare",
    label: "Cloudflare Workers AI",
    env: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
    keyUrl: "https://dash.cloudflare.com/profile/api-tokens",
    limitsUrl: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
    reset: "utc-midnight",
    pooled: true,
    dataNote: "Prompts are processed on Cloudflare's network.",
    note: "10,000 free Neurons a day. Stays free on the Workers Free plan.",
  },
  nvidia: {
    name: "nvidia",
    label: "NVIDIA API Catalog",
    env: ["NVIDIA_API_KEY"],
    keyUrl: "https://build.nvidia.com/settings/api-keys",
    limitsUrl: "https://docs.api.nvidia.com/nim/docs/product",
    reset: "none",
    pooled: false,
    dataNote: "NVIDIA offers this for prototyping and testing, not production.",
    note: "Free for NVIDIA Developer Program members. Limits are not published.",
  },
};

type Entry = Omit<ModelInfo, "provider">;

const entry = (
  id: string,
  name: string,
  tier: 1 | 2 | 3,
  contextWindow: number,
  typicalLatencyMs: number,
  limits: ModelInfo["limits"],
  extra: Partial<Entry> = {},
): Entry => ({
  id,
  name,
  tier,
  contextWindow,
  maxOutputTokens: 8_192,
  tools: true,
  typicalLatencyMs,
  limits,
  ...extra,
});

const GROQ_LIMITS = { rpm: 10, rpd: 100, tpm: 8_000, tpd: 200_000 };
const OPENROUTER_LIMITS = { rpm: 20, rpd: 50 };
const CLOUDFLARE_LIMITS = { rpm: 300, unitsPerDay: 10_000 };

const ENTRIES: Record<ProviderName, Entry[]> = {
  groq: [
    entry("openai/gpt-oss-120b", "GPT-OSS 120B", 3, 131_072, 900, GROQ_LIMITS),
    entry("qwen/qwen3.8-27b", "Qwen 3.8 27B", 3, 131_072, 700, GROQ_LIMITS),
    entry("openai/gpt-oss-20b", "GPT-OSS 20B", 2, 131_072, 500, GROQ_LIMITS),
  ],
  // Google shows per-project limits only in AI Studio, so they are learned.
  gemini: [
    entry("gemini-3.8-flash", "Gemini 3.8 Flash", 3, 1_000_000, 8_000, {}),
    entry("gemini-4-hydrogen", "Gemini 4 Hydrogen", 3, 1_000_000, 20_000, {}),
    entry("gemini-3.6-flash", "Gemini 3.6 Flash", 3, 1_000_000, 10_000, {}),
    entry("gemini-helium", "Gemini Helium", 2, 1_000_000, 3_000, {}),
    entry("gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", 2, 1_000_000, 2_500, {}),
    entry("gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite", 1, 1_000_000, 2_500, {}),
    entry("gemma-4-31b-it", "Gemma 4 31B", 2, 131_072, 8_000, {}),
  ],
  openrouter: [
    entry("nvidia/nemotron-3-ultra-550b-a55b:free", "Nemotron 3 Ultra", 3, 1_000_000, 12_000, OPENROUTER_LIMITS),
    entry("z-ai/glm-5.3:free", "GLM 5.3", 3, 1_000_000, 12_000, OPENROUTER_LIMITS),
    entry("google/gemma-4-31b-it:free", "Gemma 4 31B", 2, 262_144, 8_000, OPENROUTER_LIMITS),
    entry("openrouter/free", "OpenRouter free router", 2, 200_000, 8_000, OPENROUTER_LIMITS),
  ],
  cloudflare: [
    entry("@cf/openai/gpt-oss-120b", "GPT-OSS 120B", 3, 128_000, 3_000, CLOUDFLARE_LIMITS, {
      unitsPer1M: { input: 31_818, output: 68_182 },
    }),
    entry("@cf/openai/gpt-oss-20b", "GPT-OSS 20B", 2, 128_000, 2_000, CLOUDFLARE_LIMITS, {
      unitsPer1M: { input: 18_182, output: 27_273 },
    }),
    entry("@cf/zai-org/glm-4.7-flash", "GLM 4.7 Flash", 2, 131_072, 3_000, CLOUDFLARE_LIMITS, {
      unitsPer1M: { input: 5_500, output: 36_400 },
    }),
    entry("@cf/google/gemma-4-26b-a4b-it", "Gemma 4 26B", 2, 256_000, 3_000, CLOUDFLARE_LIMITS, {
      unitsPer1M: { input: 9_091, output: 27_273 },
    }),
  ],
  // Context windows are conservative: the catalog API does not publish them.
  nvidia: [
    entry("moonshotai/kimi-k3.1-pro", "Kimi K3.1 Pro", 3, 65_536, 12_000, {}),
    entry("nvidia/nemotron-3-ultra-550b-a55b", "Nemotron 3 Ultra", 3, 65_536, 12_000, {}),
    entry("z-ai/glm-5.3-flash", "GLM 5.3 Flash", 2, 65_536, 5_000, {}),
    entry("qwen/qwen4-35b-a3b", "Qwen 4 35B", 2, 65_536, 5_000, {}),
  ],
  // Without a key OVHcloud allows its other models one request a year (seen in
  // its rate-limit headers on the date above), so only this one is usable.
  ovh: [
    entry("Qwen3.8-27B", "Qwen 3.8 27B", 2, 32_768, 3_000, { rpm: 2 }, { maxOutputTokens: 500 }),
  ],
};

export const CATALOG: ModelInfo[] = Object.entries(ENTRIES).flatMap(
  ([provider, models]) =>
    models.map((model) => ({ ...model, provider: provider as ProviderName })),
);

export const modelKey = (provider: string, model: string) =>
  `${provider}/${model}`;

/** Defaults for a free OpenRouter model that is not in the catalog yet. */
export const OPENROUTER_DISCOVERED_LIMITS = OPENROUTER_LIMITS;

const CATALOG_KEYS = new Set(
  CATALOG.map((model) => modelKey(model.provider, model.id)),
);

/**
 * The free-only guarantee. OpenRouter marks free variants with a ":free"
 * suffix; for every other provider only catalog entries are allowed.
 */
export function isFreeModel(provider: ProviderName, model: string): boolean {
  if (provider === "openrouter") {
    return model === "openrouter/free" || model.endsWith(":free");
  }
  return CATALOG_KEYS.has(modelKey(provider, model));
}
