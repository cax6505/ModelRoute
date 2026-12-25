/**
 * The request pipeline behind every endpoint:
 * classify → rank → call → check → try the next model if a check fails → log.
 */

import { circuitBreaker } from "@/lib/core/circuit-breaker";
import { classify, classifyWithRules } from "@/lib/core/classifier";
import { logger } from "@/lib/logger";
import { isFreeModel, modelKey, PROVIDERS } from "@/lib/providers/catalog";
import { providerRegistry } from "@/lib/providers/registry";
import { CANCELLED_MESSAGE, getStore, type Sample, type Store } from "@/lib/store";
import { EvidenceBook } from "./evidence";
import { nextReset, quotaKey, quotaStatus, usageEntries } from "./quota";
import { rankModels } from "./router";
import {
  conversationText,
  messageText,
  ProviderError,
  type Attempt,
  type ClassificationResult,
  type CompletionParams,
  type CompletionResponse,
  type ErrorKind,
  type ModelInfo,
  type PriorityMode,
  type ProviderName,
  type RoutingDecision,
  type TaskType,
  type ToolCall,
  type Verification,
  type VerifySpec,
} from "./types";
import { resolveSpec, verifyAnswer } from "./verify";

const log = logger.child({ component: "gateway" });

const TOTAL_BUDGET_MS = 55_000;
/** Different models tried for one request before giving up. */
const MAX_ATTEMPTS = 6;
/** Answers that may fail a check before the best one is returned. */
const MAX_CHECKED_ANSWERS = 3;
const MAX_SAMPLES = 200;
const MAX_SAMPLE_CHARS = 8_000;
export const LEARN_SETTING = "learn";

export interface GatewayInput extends CompletionParams {
  priority?: PriorityMode;
  taskHint?: TaskType;
  verify?: VerifySpec;
  /** "provider/model" to use exactly that model. */
  pinned?: string;
  keyId?: string | null;
  /** From a visitor: answer it, but learn nothing from it and save no prompt. */
  untrusted?: boolean;
  signal?: AbortSignal;
}

export interface GatewayResult {
  id: string;
  content: string;
  toolCalls?: ToolCall[];
  finishReason: string;
  provider: ProviderName;
  model: string;
  modelName: string;
  status: "success" | "fallback";
  decision: RoutingDecision;
  verification: Verification;
  attempts: Attempt[];
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

export type GatewayEvent =
  | { type: "delta"; content?: string; toolCalls?: ToolCall[] }
  | { type: "done"; result: GatewayResult };

export interface GatewayStream {
  id: string;
  provider: ProviderName;
  model: string;
  modelName: string;
  decision: RoutingDecision;
  attempts: Attempt[];
  events: AsyncGenerator<GatewayEvent>;
  /** Stop, whether or not anything was read. Safe to call at any time. */
  cancel(): Promise<void>;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly attempts: Attempt[] = [],
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

interface Plan {
  id: string;
  startedAt: number;
  deadline: number;
  store: Store;
  input: GatewayInput;
  prompt: string;
  spec: VerifySpec;
  decision: RoutingDecision;
  models: ModelInfo[];
  estimatedTokens: number;
  attempts: Attempt[];
  /** Providers this request has shown to be unusable. */
  unusable: Set<ProviderName>;
}

// ─── Planning ────────────────────────────────────────────────

/** Everything the router needs, read in parallel. */
export async function loadRoutingState(store: Store, now = Date.now()) {
  const [models, usage, states, evidence, policies] = await Promise.all([
    providerRegistry.availableModels(),
    store.getUsage(now - 2 * 86_400_000),
    store.listModelStates(),
    store.listEvidence(),
    store.listPolicies(),
  ]);
  return { models, usage, states, evidence: new EvidenceBook(evidence), policies };
}

export const estimateTokens = (params: CompletionParams) =>
  Math.ceil(
    (params.messages.reduce(
      (sum, message) => sum + messageText(message.content).length,
      0,
    ) +
      (params.tools?.length ? JSON.stringify(params.tools).length : 0)) /
      3.5,
  );

async function classifyPrompt(
  prompt: string,
  { models, usage, states }: Awaited<ReturnType<typeof loadRoutingState>>,
): Promise<ClassificationResult> {
  const mode = process.env.CLASSIFIER_MODE;
  if (mode !== "llm" && mode !== "hybrid") return classifyWithRules(prompt);
  const small = models
    .filter(
      (model) =>
        model.tier <= 2 &&
        circuitBreaker.canTry(model.provider) &&
        !quotaStatus(model, usage, states).blocked,
    )
    .sort((a, b) => a.typicalLatencyMs - b.typicalLatencyMs)[0];
  if (!small) return classifyWithRules(prompt);
  return classify(prompt, mode, async (messages) => {
    const response = await callModel(small, {
      messages,
      maxTokens: 400,
      temperature: 0,
      timeoutMs: 5_000,
    });
    return response.content;
  });
}

async function plan(input: GatewayInput): Promise<Plan> {
  const startedAt = Date.now();
  const store = await getStore();
  const lastUser = [...input.messages].reverse().find((m) => m.role === "user");
  const prompt = messageText((lastUser ?? input.messages.at(-1))?.content ?? "");
  // Tests run code, so whatever the prompt sounds like, this is a code task.
  // Filing it elsewhere would teach the router the wrong thing.
  const knownTask: TaskType | undefined =
    input.verify?.tests && input.verify.mode !== "off" ? "code_generation" : input.taskHint;
  const state = await loadRoutingState(store);
  const classification: ClassificationResult = knownTask
    ? { taskType: knownTask, confidence: 1, method: "manual" }
    : await classifyPrompt(prompt, state);
  const estimatedTokens = estimateTokens(input);
  const decision = rankModels({
    ...state,
    classification,
    priority: input.priority ?? "quality",
    estimatedTokens,
    needsTools: Boolean(input.tools?.length),
    isProviderDown: (provider) => !circuitBreaker.canTry(provider),
    pinned: input.pinned,
  });
  return {
    id: crypto.randomUUID(),
    startedAt,
    deadline: startedAt + TOTAL_BUDGET_MS,
    store,
    input,
    prompt,
    spec: resolveSpec(input.verify, input.responseFormat),
    decision,
    models: state.models,
    estimatedTokens,
    attempts: [],
    unusable: new Set(),
  };
}

function requireCandidates(current: Plan): void {
  if (current.decision.ranked.length) return;
  const { pinned } = current.input;
  const { skipped } = current.decision;
  if (pinned && !skipped.length) {
    throw new GatewayError(
      `${pinned} is not an available free model. GET /v1/models lists what you can use.`,
      404,
      "model_not_found",
    );
  }
  if (!current.models.length) {
    throw new GatewayError(
      "No provider is set up. Add a free key on the Models page.",
      503,
      "no_providers",
    );
  }
  const reasons = [
    ...new Set(skipped.slice(0, 4).map((item) => `${item.model}: ${item.reason}`)),
  ];
  throw new GatewayError(
    `No free model can take this request right now. ${reasons.join(". ")}.`,
    503,
    "no_capacity",
    [],
    60_000,
  );
}

// ─── Calling one model ───────────────────────────────────────

export interface CallOptions extends CompletionParams {
  timeoutMs: number;
  signal?: AbortSignal;
}

function withOutputLimit(model: ModelInfo, options: CallOptions): CallOptions {
  if (options.maxTokens) return options;
  const input = estimateTokens(options);
  // Groq counts the requested output against its tokens-a-minute limit.
  const room = model.limits.tpm ? model.limits.tpm - input - 200 : Infinity;
  return {
    ...options,
    maxTokens: Math.max(
      256,
      Math.floor(Math.min(model.maxOutputTokens, room, model.limits.tpm ? 4_096 : 8_192)),
    ),
  };
}

/** Remember what an error says about a model, so it is not tried again too soon. */
async function noteFailure(store: Store, model: ModelInfo, error: ProviderError) {
  const now = Date.now();
  const provider = PROVIDERS[model.provider];
  const key = modelKey(model.provider, model.id);
  const minute = 60_000;

  if (error.kind === "unavailable" || error.kind === "timeout") {
    circuitBreaker.recordFailure(model.provider);
  } else if (error.kind === "cancelled") {
    circuitBreaker.release(model.provider);
  } else {
    // Any real reply means the provider itself is up.
    circuitBreaker.recordSuccess(model.provider);
  }

  switch (error.kind) {
    case "rate_limited": {
      if (error.dailyLimit !== undefined) {
        const until = nextReset(provider.reset, now) ?? now + 60 * minute;
        await store.observeQuota(quotaKey(model), error.dailyLimit, 0);
        await store.blockModel(quotaKey(model), until, "Free quota for today is used up");
        return;
      }
      const wait = Math.min(Math.max(error.retryAfterMs ?? minute, 1_000), 1440 * minute);
      await store.blockModel(
        error.modelOnly ? key : quotaKey(model),
        now + wait,
        "Rate limited by the provider",
      );
      return;
    }
    case "auth":
      await store.blockModel(
        `${model.provider}/*`,
        now + 10 * minute,
        `${provider.label} rejected the key`,
      );
      return;
    case "payment_required":
      await store.blockModel(
        `${model.provider}/*`,
        now + 1440 * minute,
        `${provider.label} asked for payment, so it is not being used`,
      );
      return;
    case "model_missing":
      await store.blockModel(key, now + 1440 * minute, "The provider retired this model");
      return;
    case "unavailable":
      await store.blockModel(key, now + minute, "Temporarily overloaded");
      return;
  }
}

async function noteSuccess(
  store: Store,
  model: ModelInfo,
  usage: { inputTokens: number; outputTokens: number },
  rate: CompletionResponse["rate"],
) {
  circuitBreaker.recordSuccess(model.provider);
  await Promise.all([
    store.addUsage(usageEntries(model, usage)),
    rate?.limitRequests && rate.remainingRequests !== undefined
      ? store.observeQuota(quotaKey(model), rate.limitRequests, rate.remainingRequests)
      : undefined,
  ]);
}

/** Call one model with full quota and health accounting. */
export async function callModel(
  model: ModelInfo,
  options: CallOptions,
): Promise<CompletionResponse> {
  const store = await getStore();
  const provider = providerRegistry.getProvider(model.provider);
  if (!provider || !isFreeModel(model.provider, model.id)) {
    throw new ProviderError("Not configured", model.provider, "model_missing");
  }
  if (!circuitBreaker.isAvailable(model.provider)) {
    throw new ProviderError("Recovering from an outage", model.provider, "unavailable");
  }
  try {
    await store.addUsage(usageEntries(model, { requests: 1 }));
    const response = await provider.complete({
      ...withOutputLimit(model, options),
      model: model.id,
    });
    await noteSuccess(store, model, response, response.rate);
    return response;
  } catch (error) {
    const failure = toProviderError(error, model);
    await noteFailure(store, model, failure);
    throw failure;
  }
}

const toProviderError = (error: unknown, model: ModelInfo) =>
  error instanceof ProviderError
    ? error
    : new ProviderError(
        error instanceof Error ? error.message : "Unknown error",
        model.provider,
        "unavailable",
      );

const FAILURE_TEXT: Record<ErrorKind, string> = {
  rate_limited: "Rate limited",
  auth: "Key rejected",
  payment_required: "Asked for payment",
  model_missing: "Model no longer available",
  bad_request: "Rejected the request",
  too_large: "Request too large",
  timeout: "Took too long",
  unavailable: "Unavailable",
  cancelled: "Cancelled",
};

function recordAttemptFailure(
  current: Plan,
  model: ModelInfo,
  error: ProviderError,
  latencyMs: number,
) {
  if (
    error.kind === "auth" ||
    error.kind === "payment_required" ||
    (error.kind === "rate_limited" && PROVIDERS[model.provider].pooled && !error.modelOnly)
  ) {
    current.unusable.add(model.provider);
  }
  current.attempts.push({
    provider: model.provider,
    model: model.id,
    outcome: error.kind,
    latencyMs,
    // Provider text can be long or odd, so only client mistakes quote it.
    detail:
      error.kind === "bad_request"
        ? `${FAILURE_TEXT.bad_request}: ${error.message}`
        : FAILURE_TEXT[error.kind],
  });
  log.warn("Model call failed", {
    requestId: current.id,
    provider: model.provider,
    model: model.id,
    kind: error.kind,
    status: error.statusCode,
    error: error.message,
  });
}

/** Candidates in order, dropping providers that just proved unusable. */
function* candidates(current: Plan): Generator<ModelInfo> {
  let tried = 0;
  for (const ranked of current.decision.ranked) {
    if (tried >= MAX_ATTEMPTS || Date.now() >= current.deadline - 1_000) return;
    if (current.unusable.has(ranked.provider)) continue;
    // Two models rejecting the same request means the request is at fault.
    const rejections = current.attempts.filter((a) => a.outcome === "bad_request");
    if (rejections.length >= 2) return;
    const model = current.models.find(
      (item) => item.provider === ranked.provider && item.id === ranked.model,
    );
    if (!model) continue;
    tried++;
    yield model;
  }
}

const attemptTimeout = (current: Plan, model: ModelInfo) =>
  Math.max(
    1_000,
    Math.min(
      current.deadline - Date.now(),
      Math.max(15_000, Math.min(model.typicalLatencyMs * 3, 40_000)),
    ),
  );

function paramsFor(current: Plan): CompletionParams {
  const { input, spec } = current;
  return {
    messages: spec.tests
      ? [
          {
            role: "system",
            content:
              "Answer with one fenced JavaScript code block that defines what is asked for at the top level. Do not include tests.",
          },
          ...input.messages,
        ]
      : input.messages,
    maxTokens: input.maxTokens,
    temperature: input.temperature,
    topP: input.topP,
    stop: input.stop,
    seed: input.seed,
    tools: input.tools,
    toolChoice: input.toolChoice,
    responseFormat: input.responseFormat,
  };
}

async function check(
  current: Plan,
  model: ModelInfo,
  answer: { content: string; toolCalls?: ToolCall[]; finishReason: string; latencyMs: number },
): Promise<Verification> {
  if (answer.toolCalls?.length) return { status: "unchecked", checks: [] };
  const verification = await verifyAnswer({
    spec: current.spec,
    taskType: current.decision.taskType,
    prompt: current.prompt,
    source: conversationText(current.input.messages),
    answer: answer.content,
    finishReason: answer.finishReason,
    callerLimitedTokens: Boolean(current.input.maxTokens),
  });
  if (verification.status !== "unchecked" && !current.input.untrusted) {
    await current.store
      .addEvidence({
        taskType: current.decision.taskType,
        provider: model.provider,
        model: model.id,
        source: "check",
        passed: verification.status === "passed",
        latencyMs: answer.latencyMs,
      })
      .catch(warn("Evidence was not saved"));
  }
  return verification;
}

const warn = (message: string) => (error: unknown) =>
  log.warn(message, { error: error instanceof Error ? error.message : "Unknown" });

// ─── Non-streaming ───────────────────────────────────────────

export async function complete(input: GatewayInput): Promise<GatewayResult> {
  return runComplete(await plan(input));
}

async function runComplete(current: Plan): Promise<GatewayResult> {
  try {
    requireCandidates(current);
    let best: GatewayResult | null = null;
    let bestPassed = -1;
    let checkedAnswers = 0;

    for (const model of candidates(current)) {
      const startedAt = Date.now();
      let response: CompletionResponse;
      try {
        response = await callModel(model, {
          ...paramsFor(current),
          timeoutMs: attemptTimeout(current, model),
          signal: current.input.signal,
        });
      } catch (error) {
        const failure = toProviderError(error, model);
        recordAttemptFailure(current, model, failure, Date.now() - startedAt);
        if (failure.kind === "cancelled") break;
        continue;
      }
      const verification = await check(current, model, response);
      const failed = verification.checks.filter((item) => !item.passed);
      current.attempts.push({
        provider: model.provider,
        model: model.id,
        outcome: failed.length ? "failed_check" : "answered",
        latencyMs: response.latencyMs,
        detail: failed.length
          ? `${failed[0].name}: ${failed[0].detail}`
          : verification.status === "passed"
            ? `Passed ${verification.checks.length} ${verification.checks.length === 1 ? "check" : "checks"}`
            : "Answered",
      });
      const result = buildResult(current, model, response, verification);
      if (!failed.length) return await finish(current, result);

      const passed = verification.checks.length - failed.length;
      if (response.content.trim() && passed > bestPassed) {
        best = result;
        bestPassed = passed;
      }
      if (++checkedAnswers >= MAX_CHECKED_ANSWERS) break;
    }

    // Better an answer that is clearly marked as failing than none.
    if (best) return await finish(current, buildFinal(current, best));
    throw failureFor(current);
  } catch (error) {
    await logFailure(current, error);
    throw error;
  }
}

const buildFinal = (current: Plan, result: GatewayResult): GatewayResult => ({
  ...result,
  attempts: current.attempts,
  latencyMs: Date.now() - current.startedAt,
});

function buildResult(
  current: Plan,
  model: ModelInfo,
  response: Pick<
    CompletionResponse,
    "content" | "toolCalls" | "finishReason" | "inputTokens" | "outputTokens"
  >,
  verification: Verification,
): GatewayResult {
  const first = current.decision.ranked[0];
  return {
    id: current.id,
    content: response.content,
    toolCalls: response.toolCalls,
    finishReason: response.finishReason,
    provider: model.provider,
    model: model.id,
    modelName: model.name,
    status:
      first.provider === model.provider && first.model === model.id
        ? "success"
        : "fallback",
    decision: current.decision,
    verification,
    attempts: current.attempts,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    latencyMs: Date.now() - current.startedAt,
  };
}

function failureFor(current: Plan): GatewayError {
  const { attempts } = current;
  const last = attempts.at(-1);
  if (last?.outcome === "cancelled") {
    return new GatewayError(CANCELLED_MESSAGE, 499, "cancelled", attempts);
  }
  const rejected = attempts.filter((attempt) => attempt.outcome === "bad_request");
  if (rejected.length && rejected.length === attempts.length) {
    return new GatewayError(rejected[0].detail, 400, "invalid_request", attempts);
  }
  const summary = attempts
    .map((attempt) => `${attempt.model}: ${attempt.detail.toLowerCase()}`)
    .join("; ");
  return new GatewayError(
    `No free model could answer. ${summary || "The time limit was reached"}.`,
    attempts.length && attempts.every((a) => a.outcome === "rate_limited") ? 429 : 503,
    "all_models_failed",
    attempts,
    30_000,
  );
}

// ─── Streaming ───────────────────────────────────────────────

export async function stream(input: GatewayInput): Promise<GatewayStream> {
  const current = await plan(input);

  if (current.spec.mode === "strict") {
    // Nothing is shown until it has been checked.
    const result = await runComplete(current);
    return {
      id: current.id,
      provider: result.provider,
      model: result.model,
      modelName: result.modelName,
      decision: result.decision,
      attempts: result.attempts,
      events: (async function* () {
        yield { type: "delta", content: result.content, toolCalls: result.toolCalls };
        yield { type: "done", result };
      })(),
      cancel: async () => undefined,
    };
  }

  try {
    requireCandidates(current);
    for (const model of candidates(current)) {
      const opened = await openStream(current, model);
      if (!opened) {
        if (current.attempts.at(-1)?.outcome === "cancelled") break;
        continue;
      }
      return {
        id: current.id,
        provider: model.provider,
        model: model.id,
        modelName: model.name,
        decision: current.decision,
        attempts: current.attempts,
        ...startRelay(current, model, opened),
      };
    }
    throw failureFor(current);
  } catch (error) {
    await logFailure(current, error);
    throw error;
  }
}

interface OpenStream {
  startedAt: number;
  controller: AbortController;
  first: Collected;
  rest: AsyncGenerator<import("./types").StreamChunk>;
}

interface Collected {
  content: string;
  toolCalls: ToolCall[];
  finishReason?: string;
  usage?: { inputTokens: number; outputTokens: number };
  rate?: CompletionResponse["rate"];
}

/**
 * Start a stream and wait for the first real output. Until then a different
 * model can still take over without the caller noticing.
 */
async function openStream(current: Plan, model: ModelInfo): Promise<OpenStream | null> {
  const startedAt = Date.now();
  const provider = providerRegistry.getProvider(model.provider);
  if (!provider || !circuitBreaker.isAvailable(model.provider)) return null;

  const controller = new AbortController();
  const forward = () => controller.abort();
  if (current.input.signal?.aborted) controller.abort();
  current.input.signal?.addEventListener("abort", forward, { once: true });
  let slow = false;
  const timer = setTimeout(() => {
    slow = true;
    controller.abort();
  }, attemptTimeout(current, model));

  const first: Collected = { content: "", toolCalls: [] };
  try {
    await current.store.addUsage(usageEntries(model, { requests: 1 }));
    const options = withOutputLimit(model, {
      ...paramsFor(current),
      timeoutMs: Math.max(1_000, current.deadline - Date.now()),
    });
    const rest = provider.stream({
      ...options,
      model: model.id,
      signal: controller.signal,
    });
    while (true) {
      const { value, done } = await rest.next();
      if (done) {
        if (first.finishReason === "length") return { startedAt, controller, first, rest };
        throw new ProviderError("Empty answer", model.provider, "unavailable");
      }
      collect(first, value);
      if (first.content.trim() || first.toolCalls.length) {
        return { startedAt, controller, first, rest };
      }
    }
  } catch (error) {
    const failure = slow
      ? new ProviderError("Timed out", model.provider, "timeout", 408)
      : toProviderError(error, model);
    recordAttemptFailure(current, model, failure, Date.now() - startedAt);
    await noteFailure(current.store, model, failure);
    current.input.signal?.removeEventListener("abort", forward);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function collect(into: Collected, chunk: import("./types").StreamChunk) {
  if (chunk.content) into.content += chunk.content;
  if (chunk.toolCalls) into.toolCalls.push(...chunk.toolCalls);
  if (chunk.finishReason) into.finishReason = chunk.finishReason;
  if (chunk.usage) into.usage = chunk.usage;
  if (chunk.rate) into.rate = chunk.rate;
}

/** Free everything a stream holds when its reader leaves before the end. */
async function abandon(current: Plan, model: ModelInfo, opened: OpenStream) {
  // Stop paying for tokens nobody reads.
  opened.controller.abort();
  await opened.rest.return(undefined).catch(() => undefined);
  circuitBreaker.release(model.provider);
  await logFailure(current, new GatewayError(CANCELLED_MESSAGE, 499, "cancelled"));
}

/**
 * A generator that was never read skips its own clean-up, so a caller who
 * leaves in the first moment needs a separate way to stop the stream.
 */
function startRelay(
  current: Plan,
  model: ModelInfo,
  opened: OpenStream,
): Pick<GatewayStream, "events" | "cancel"> {
  let read = false;
  const relayed = relay(current, model, opened);
  return {
    events: (async function* () {
      if (read) return;
      read = true;
      yield* relayed;
    })(),
    cancel: async () => {
      if (read) return void (await relayed.return(undefined));
      read = true;
      await abandon(current, model, opened);
    },
  };
}

async function* relay(
  current: Plan,
  model: ModelInfo,
  opened: OpenStream,
): AsyncGenerator<GatewayEvent> {
  const all = opened.first;
  let settled = false;
  try {
    yield {
      type: "delta",
      content: all.content || undefined,
      toolCalls: all.toolCalls.length ? [...all.toolCalls] : undefined,
    };
    for await (const chunk of opened.rest) {
      collect(all, chunk);
      if (chunk.content || chunk.toolCalls) {
        yield { type: "delta", content: chunk.content, toolCalls: chunk.toolCalls };
      }
    }
    const usage = all.usage ?? {
      inputTokens: current.estimatedTokens,
      outputTokens: Math.ceil(all.content.length / 3.5),
    };
    await noteSuccess(current.store, model, usage, all.rate);
    const latencyMs = Date.now() - opened.startedAt;
    const response = {
      content: all.content,
      toolCalls: all.toolCalls.length ? mergeToolCalls(all.toolCalls) : undefined,
      finishReason:
        all.finishReason ?? (all.toolCalls.length ? "tool_calls" : "stop"),
      ...usage,
      latencyMs,
    };
    const verification = await check(current, model, response);
    const failed = verification.checks.find((item) => !item.passed);
    current.attempts.push({
      provider: model.provider,
      model: model.id,
      outcome: failed ? "failed_check" : "answered",
      latencyMs,
      detail: failed ? `${failed.name}: ${failed.detail}` : "Answered",
    });
    settled = true;
    const result = await finish(
      current,
      buildResult(current, model, response, verification),
    );
    yield { type: "done", result };
  } catch (error) {
    settled = true;
    const failure = toProviderError(error, model);
    recordAttemptFailure(current, model, failure, Date.now() - opened.startedAt);
    await noteFailure(current.store, model, failure);
    const reported =
      failure.kind === "cancelled"
        ? new GatewayError(CANCELLED_MESSAGE, 499, "cancelled", current.attempts)
        : new GatewayError(
            `${model.name} stopped part-way through its answer.`,
            502,
            "stream_interrupted",
            current.attempts,
          );
    await logFailure(current, reported);
    throw reported;
  } finally {
    if (!settled) await abandon(current, model, opened);
  }
}

/** Join streamed tool-call fragments into whole calls. */
export function mergeToolCalls(fragments: ToolCall[]): ToolCall[] {
  const calls = new Map<number, ToolCall>();
  for (const fragment of fragments) {
    const index = fragment.index ?? calls.size;
    const call = calls.get(index);
    if (!call) {
      const { index: _index, ...rest } = fragment;
      void _index;
      calls.set(index, { ...rest, function: { ...fragment.function } });
      continue;
    }
    if (fragment.id) call.id = fragment.id;
    call.function = {
      name: call.function?.name ?? fragment.function?.name,
      arguments:
        (call.function?.arguments ?? "") + (fragment.function?.arguments ?? ""),
    };
  }
  return [...calls.values()];
}

// ─── Records ─────────────────────────────────────────────────

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Buffer.from(digest).toString("hex");
}

async function finish(current: Plan, result: GatewayResult): Promise<GatewayResult> {
  const { input, store, decision, prompt } = current;
  const promptHash = await sha256(prompt);
  const keepText = process.env.LOG_FULL_PROMPTS === "true" && !input.untrusted;
  await Promise.all([
    store
      .logRequest({
        id: current.id,
        createdAt: current.startedAt,
        keyId: input.keyId ?? null,
        taskType: decision.taskType,
        classifier: decision.classifierMode,
        provider: result.provider,
        model: result.model,
        priority: decision.priority,
        reason: decision.reason,
        status: result.status,
        verification: result.verification,
        latencyMs: result.latencyMs,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        promptHash,
        promptLength: prompt.length,
        promptText: keepText ? prompt : null,
        responseText: keepText ? result.content : null,
        trace: result.attempts,
        error: null,
        feedback: null,
      })
      .catch(warn("The request was not logged")),
    keepSample(current, promptHash).catch(warn("The sample was not saved")),
  ]);
  return result;
}

async function logFailure(current: Plan, error: unknown): Promise<void> {
  const last = current.attempts.at(-1) ?? current.decision.ranked[0];
  await current.store
    .logRequest({
      id: current.id,
      createdAt: current.startedAt,
      keyId: current.input.keyId ?? null,
      taskType: current.decision.taskType,
      classifier: current.decision.classifierMode,
      provider: last?.provider ?? "none",
      model: last?.model ?? "none",
      priority: current.decision.priority,
      reason: current.decision.reason,
      status: "error",
      verification: { status: "unchecked", checks: [] },
      latencyMs: Date.now() - current.startedAt,
      inputTokens: 0,
      outputTokens: 0,
      promptHash: await sha256(current.prompt),
      promptLength: current.prompt.length,
      promptText: null,
      responseText: null,
      trace: current.attempts,
      error: error instanceof Error ? error.message.slice(0, 500) : "Unknown error",
      feedback: null,
    })
    .catch(warn("The failed request was not logged"));
}

const SECRET =
  /-----BEGIN [A-Z ]*PRIVATE KEY|\b(sk|gsk|pk|rk|gh[opsu]|github_pat|glpat|hf|nvapi|npm|xox[abp]|mr_live)[-_][A-Za-z0-9_-]{16,}|\bbearer\s+[\w.~+/-]{16,}|\b[a-z][a-z\d+.-]*:\/\/[^\s:@/]*:[^\s@/]+@|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{30,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.|\b(password|passwd|passphrase|passcode|secret|token|api[ _-]?key)\b["']?\s*(?::|=|\bis\b)\s*\S{4,}/i;

/** Prompts are kept for Night Shift only when the owner has turned it on. */
export function isSafeSample(messages: GatewayInput["messages"]): boolean {
  const text = messages.map((message) => messageText(message.content)).join("\n");
  const plain = messages.every(
    (message) =>
      message.role !== "tool" &&
      !message.tool_calls &&
      (typeof message.content === "string" ||
        message.content?.every((part) => part.type === "text")),
  );
  return plain && text.length <= MAX_SAMPLE_CHARS && !SECRET.test(text);
}

async function keepSample(current: Plan, promptHash: string) {
  const { input, store, decision, spec } = current;
  if (input.untrusted || input.tools?.length || !isSafeSample(input.messages)) return;
  if ((await store.getSetting(LEARN_SETTING)) !== "on") return;
  const sample: Sample = {
    id: promptHash.slice(0, 32),
    createdAt: current.startedAt,
    taskType: decision.taskType,
    messages: input.messages,
    verify: { ...spec, mode: "auto" },
  };
  await store.addSample(sample, MAX_SAMPLES);
}
