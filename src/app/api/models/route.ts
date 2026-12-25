import { errorResponse, HttpError, ownerRoute, readBody } from "@/lib/api/http";
import { canSaveKeys, providerCredentials, saveKeys } from "@/lib/config/runtime";
import { circuitBreaker } from "@/lib/core/circuit-breaker";
import { loadRoutingState } from "@/lib/core/gateway";
import { quotaStatus } from "@/lib/core/quota";
import { PROVIDER_NAMES, ProviderError } from "@/lib/core/types";
import { CATALOG_CHECKED_ON, PROVIDERS } from "@/lib/providers/catalog";
import { providerRegistry } from "@/lib/providers/registry";
import { SaveKeysSchema } from "@/lib/schemas";
import { getStore, storageInfo } from "@/lib/store";

async function overview() {
  const store = await getStore();
  const [state, retired] = await Promise.all([
    loadRoutingState(store),
    providerRegistry.retiredModels(),
  ]);
  const now = Date.now();
  return {
    checkedOn: CATALOG_CHECKED_ON,
    canSaveKeys: canSaveKeys(),
    storage: storageInfo(),
    retired,
    providers: PROVIDER_NAMES.map((name) => {
      const info = PROVIDERS[name];
      const credentials = providerCredentials(name);
      const block = state.states.get(`${name}/*`);
      const blocked = (block?.blockedUntil ?? 0) > now ? block : null;
      const circuit = circuitBreaker.getStatus(name);
      const models = state.models
        .filter((model) => model.provider === name)
        .map((model) => {
          const quota = quotaStatus(model, state.usage, state.states, { now });
          return {
            id: model.id,
            name: model.name,
            tier: model.tier,
            tools: model.tools,
            contextWindow: model.contextWindow,
            discovered: Boolean(model.discovered),
            quota,
          };
        });
      return {
        name,
        label: info.label,
        env: info.env,
        keyUrl: info.keyUrl,
        limitsUrl: info.limitsUrl,
        note: info.note,
        dataNote: info.dataNote,
        pooled: info.pooled,
        configured: credentials.configured,
        source: credentials.source,
        status: !credentials.configured
          ? ("off" as const)
          : circuit.state === "OPEN"
            ? ("down" as const)
            : blocked
              ? ("blocked" as const)
              : ("ready" as const),
        statusDetail:
          blocked?.blockReason ??
          (circuit.state === "OPEN" ? "Several requests failed in a row" : null),
        statusUntil: blocked?.blockedUntil ?? circuit.nextRetryAt,
        models,
      };
    }),
  };
}

export type ModelsOverview = Awaited<ReturnType<typeof overview>>;

export const GET = ownerRoute(async () => Response.json(await overview()));

/** Save or remove a provider key, checking it before it is stored. */
export const PUT = ownerRoute(async (request) => {
  if (!canSaveKeys()) {
    return errorResponse(
      new HttpError(409, "read_only", "On this host, set provider keys as environment variables."),
    );
  }
  const { provider, values } = await readBody(request, SaveKeysSchema);
  const names = PROVIDERS[provider].env;
  if (!names.length) {
    throw new HttpError(400, "no_key_needed", `${PROVIDERS[provider].label} does not need a key.`);
  }
  if (providerCredentials(provider).source === "environment") {
    throw new HttpError(
      409,
      "set_in_environment",
      `${names.join(" and ")} is set in the environment. Change it there.`,
    );
  }
  const store = await getStore();
  if (!values) {
    saveKeys(Object.fromEntries(names.map((name) => [name, null])));
    return Response.json(await overview());
  }
  const missing = names.filter((name) => !values[name]);
  if (missing.length) {
    throw new HttpError(400, "missing_value", `Enter ${missing.join(" and ")}.`);
  }
  const previous = providerCredentials(provider).values;
  saveKeys(Object.fromEntries(names.map((name) => [name, values[name]])));
  const problem = await testKey(provider);
  if (problem) {
    // Put back whatever worked before.
    saveKeys(Object.fromEntries(names.map((name) => [name, previous[name] ?? null])));
    throw new HttpError(400, "key_rejected", problem);
  }
  await store.clearBlocks(provider);
  return Response.json(await overview());
});

/** One tiny request. Returns the problem, or null when the key works. */
async function testKey(name: (typeof PROVIDER_NAMES)[number]): Promise<string | null> {
  const client = providerRegistry.getProvider(name);
  const label = PROVIDERS[name].label;
  if (!client) return `${label} could not be set up with that key.`;
  const models = (await providerRegistry.availableModels())
    .filter((model) => model.provider === name)
    .sort((a, b) => a.typicalLatencyMs - b.typicalLatencyMs);
  if (!models.length) return `${label} is not serving any free model right now.`;
  try {
    await client.complete({
      model: models[0].id,
      messages: [{ role: "user", content: "Reply with: ok" }],
      maxTokens: 64,
      timeoutMs: 20_000,
    });
    return null;
  } catch (error) {
    if (error instanceof ProviderError) {
      if (error.kind === "auth") return `${label} rejected that key.`;
      if (error.kind === "payment_required") return `${label} asked for payment for this key.`;
    }
    // Busy or slow is not the key's fault.
    return null;
  }
}
