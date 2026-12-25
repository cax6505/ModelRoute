/**
 * Builds provider clients from whatever keys are configured, and keeps the
 * catalog honest by comparing it with what each provider actually serves.
 */

import type {
  DiscoveredModel,
  LLMProvider,
  ModelInfo,
  ProviderName,
} from "@/lib/core/types";
import { PROVIDER_NAMES } from "@/lib/core/types";
import { isServerless, providerCredentials } from "@/lib/config/runtime";
import { logger } from "@/lib/logger";
import { CATALOG, modelKey, OPENROUTER_DISCOVERED_LIMITS } from "./catalog";
import { OpenAICompatibleProvider, type ProviderConfig } from "./openai-compatible";

const log = logger.child({ component: "provider-registry" });
const MODEL_LIST_TTL_MS = 60 * 60 * 1000;
const MODEL_LIST_RETRY_MS = 5 * 60 * 1000;

/** Free OpenRouter models that can hold a text conversation. */
export function parseOpenRouterModels(
  data: Record<string, unknown>[],
): DiscoveredModel[] {
  return data.flatMap((model) => {
    const id = String(model.id);
    const pricing = (model.pricing ?? {}) as Record<string, string>;
    const free = Number(pricing.prompt) === 0 && Number(pricing.completion) === 0;
    const modality = String(
      (model.architecture as { modality?: string } | undefined)?.modality ?? "",
    );
    const listed = id === "openrouter/free" || id.endsWith(":free");
    // "~" ids are moving aliases of models that are already listed.
    if (!free || !listed || id.startsWith("~") || !modality.endsWith("->text")) {
      return [];
    }
    const supported = (model.supported_parameters ?? []) as string[];
    return [
      {
        id,
        name: String(model.name ?? id).replace(/\s*\(free\)$/i, ""),
        contextWindow: Number(model.context_length) || undefined,
        maxOutputTokens:
          Number(
            (model.top_provider as { max_completion_tokens?: number } | undefined)
              ?.max_completion_tokens,
          ) || undefined,
        tools: supported.includes("tools"),
      },
    ];
  });
}

function configFor(name: ProviderName): ProviderConfig | null {
  const credentials = providerCredentials(name);
  if (!credentials.configured) return null;
  const keys = credentials.values;
  switch (name) {
    case "groq":
      return { name, baseUrl: "https://api.groq.com/openai/v1", apiKey: keys.GROQ_API_KEY };
    case "gemini":
      return {
        name,
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        apiKey: keys.GEMINI_API_KEY,
      };
    case "openrouter":
      return {
        name,
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: keys.OPENROUTER_API_KEY,
        headers: { "X-Title": "ModelRoute" },
        parseModels: parseOpenRouterModels,
      };
    case "cloudflare":
      return {
        name,
        baseUrl: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(keys.CLOUDFLARE_ACCOUNT_ID)}/ai/v1`,
        apiKey: keys.CLOUDFLARE_API_TOKEN,
        canListModels: false,
      };
    case "nvidia":
      return {
        name,
        baseUrl: "https://integrate.api.nvidia.com/v1",
        apiKey: keys.NVIDIA_API_KEY,
      };
    case "ovh":
      return {
        name,
        baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
        // Answers are capped at 500 tokens, which hidden reasoning would use up.
        extraBody: { reasoning_effort: "none" },
      };
  }
}

export class ProviderRegistry {
  private clients = new Map<ProviderName, { signature: string; client: LLMProvider }>();
  private lists = new Map<
    ProviderName,
    { signature: string; expiresAt: number; models: DiscoveredModel[] | null }
  >();
  private loading = new Map<
    ProviderName,
    { signature: string; models: Promise<DiscoveredModel[] | null> }
  >();
  private overrides = new Map<ProviderName, LLMProvider>();

  /** Replace a provider, or remove all replacements. Used by tests. */
  override(providers: LLMProvider[] | null): void {
    this.overrides = new Map((providers ?? []).map((p) => [p.name, p]));
    this.lists.clear();
    this.loading.clear();
  }

  getProvider(name: ProviderName): LLMProvider | undefined {
    if (this.overrides.size) return this.overrides.get(name);
    const config = configFor(name);
    if (!config) return undefined;
    // Rebuilt only when the key changes, so saving a key takes effect at once.
    const signature = `${config.baseUrl}|${config.apiKey ?? ""}`;
    const existing = this.clients.get(name);
    if (existing?.signature === signature) return existing.client;
    const client = new OpenAICompatibleProvider(config);
    this.clients.set(name, { signature, client });
    this.lists.delete(name);
    return client;
  }

  configuredProviders(): ProviderName[] {
    return PROVIDER_NAMES.filter((name) => this.getProvider(name));
  }

  /**
   * Models that can be called right now: catalog entries the provider still
   * serves, plus any new free OpenRouter models.
   */
  async availableModels(): Promise<ModelInfo[]> {
    const lists = await Promise.all(
      this.configuredProviders().map(async (name) => ({
        name,
        served: await this.servedModels(name),
      })),
    );
    return lists.flatMap(({ name, served }) => {
      const known = CATALOG.filter((model) => model.provider === name);
      if (!served) return known;
      const byId = new Map(served.map((model) => [model.id, model]));
      const live = known
        .filter((model) => byId.has(model.id))
        .map((model) => {
          const fresh = byId.get(model.id)!;
          return {
            ...model,
            contextWindow: fresh.contextWindow ?? model.contextWindow,
            tools: fresh.tools ?? model.tools,
          };
        });
      if (name !== "openrouter") return live;
      const knownIds = new Set(known.map((model) => model.id));
      const discovered: ModelInfo[] = served
        .filter((model) => !knownIds.has(model.id))
        .map((model) => ({
          id: model.id,
          name: model.name ?? model.id,
          provider: name,
          tier: 1,
          contextWindow: model.contextWindow ?? 32_768,
          maxOutputTokens: Math.min(model.maxOutputTokens ?? 8_192, 8_192),
          tools: model.tools ?? false,
          typicalLatencyMs: 10_000,
          limits: OPENROUTER_DISCOVERED_LIMITS,
          discovered: true,
        }));
      return [...live, ...discovered];
    });
  }

  /** Catalog models a provider has stopped serving. */
  async retiredModels(): Promise<string[]> {
    const retired: string[] = [];
    for (const name of this.configuredProviders()) {
      const served = await this.servedModels(name);
      if (!served) continue;
      const ids = new Set(served.map((model) => model.id));
      for (const model of CATALOG) {
        if (model.provider === name && !ids.has(model.id)) {
          retired.push(modelKey(name, model.id));
        }
      }
    }
    return retired;
  }

  private async servedModels(name: ProviderName): Promise<DiscoveredModel[] | null> {
    const provider = this.getProvider(name);
    if (!provider) return null;
    const signature = this.clients.get(name)?.signature ?? "override";
    const cached = this.lists.get(name);
    if (cached && cached.signature === signature && cached.expiresAt > Date.now()) {
      return cached.models;
    }
    let current = this.loading.get(name);
    if (current?.signature !== signature) {
      // Callers that arrive together share one request.
      const started = { signature, models: this.fetchModels(name, provider, signature) };
      this.loading.set(name, started);
      void started.models.finally(() => {
        if (this.loading.get(name) === started) this.loading.delete(name);
      });
      current = started;
    }
    // An hour-old list is still good to show while a new one is on its way.
    const usable = cached?.signature === signature ? cached.models : null;
    return usable && !isServerless() ? usable : current!.models;
  }

  /** Never rejects: a failure falls back to the last list. */
  private async fetchModels(
    name: ProviderName,
    provider: LLMProvider,
    signature: string,
  ): Promise<DiscoveredModel[] | null> {
    const last = this.lists.get(name);
    const previous = last?.signature === signature ? last.models : null;
    try {
      const models = await provider.listModels(AbortSignal.timeout(4_000));
      // An empty list is far more likely a hiccup than a shutdown.
      const usable = models?.length ? models : null;
      this.lists.set(name, {
        signature,
        expiresAt: Date.now() + MODEL_LIST_TTL_MS,
        models: usable,
      });
      return usable;
    } catch (error) {
      log.warn("Model list unavailable; using the built-in catalog", {
        provider: name,
        error: error instanceof Error ? error.message : "Unknown",
      });
      this.lists.set(name, {
        signature,
        expiresAt: Date.now() + MODEL_LIST_RETRY_MS,
        models: previous,
      });
      return previous;
    }
  }
}

const globalForProviders = globalThis as unknown as {
  modelrouteRegistry?: ProviderRegistry;
};

export const providerRegistry = (globalForProviders.modelrouteRegistry ??=
  new ProviderRegistry());
