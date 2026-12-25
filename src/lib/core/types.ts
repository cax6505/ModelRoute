/**
 * Core domain types. Framework-agnostic: nothing here imports Next.js.
 */

export const TASK_TYPES = [
  "code_generation",
  "summarization",
  "extraction",
  "creative_writing",
  "reasoning",
  "simple_qa",
  "translation",
  "general",
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

/**
 * quality: best measured answers. fast: lowest latency.
 * cheap: every model is free, so this spends the most plentiful quota first.
 */
export const PRIORITY_MODES = ["quality", "fast", "cheap"] as const;
export type PriorityMode = (typeof PRIORITY_MODES)[number];

export const PROVIDER_NAMES = [
  "groq",
  "gemini",
  "openrouter",
  "cloudflare",
  "nvidia",
  "ovh",
] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

// ─── Messages (OpenAI chat format) ───────────────────────────

export interface ContentPart {
  type: string;
  text?: string;
  [key: string]: unknown;
}

/** Kept loose on purpose: Gemini needs its extra_content echoed back. */
export interface ToolCall {
  id?: string;
  type?: string;
  index?: number;
  function?: { name?: string; arguments?: string };
  [key: string]: unknown;
}

export interface Message {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  name?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ResponseFormat {
  type: string;
  json_schema?: { name?: string; schema?: unknown; strict?: boolean | null };
}

// ─── Models and quotas ───────────────────────────────────────

export interface QuotaLimits {
  /** Requests per minute. */
  rpm?: number;
  /** Requests per day. */
  rpd?: number;
  /** Tokens per minute. */
  tpm?: number;
  /** Tokens per day. */
  tpd?: number;
  /** Provider-specific daily allowance (Cloudflare neurons). */
  unitsPerDay?: number;
}

/** How a provider's daily allowance refills. */
export type QuotaReset = "utc-midnight" | "pacific-midnight" | "rolling" | "none";

export interface ModelInfo {
  id: string;
  name: string;
  provider: ProviderName;
  contextWindow: number;
  maxOutputTokens: number;
  /** Starting estimate before any evidence: 1 small, 2 mid-size, 3 large. */
  tier: 1 | 2 | 3;
  tools: boolean;
  /** Typical latency in ms, used until real latency has been measured. */
  typicalLatencyMs: number;
  limits: QuotaLimits;
  /** Daily units consumed per 1M tokens (Cloudflare). */
  unitsPer1M?: { input: number; output: number };
  /** Discovered from the provider at runtime instead of listed in the catalog. */
  discovered?: boolean;
}

export interface CompletionParams {
  messages: Message[];
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string | string[];
  seed?: number;
  tools?: unknown[];
  toolChoice?: unknown;
  responseFormat?: ResponseFormat;
}

export interface CompletionRequest extends CompletionParams {
  model: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RateSignal {
  limitRequests?: number;
  remainingRequests?: number;
}

export interface CompletionResponse {
  content: string;
  toolCalls?: ToolCall[];
  finishReason: string;
  model: string;
  provider: ProviderName;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  rate?: RateSignal;
}

export interface StreamChunk {
  content?: string;
  toolCalls?: ToolCall[];
  finishReason?: string;
  usage?: { inputTokens: number; outputTokens: number };
  rate?: RateSignal;
}

export interface LLMProvider {
  readonly name: ProviderName;
  complete(request: CompletionRequest): Promise<CompletionResponse>;
  stream(request: CompletionRequest): AsyncGenerator<StreamChunk>;
  /** IDs the provider currently serves for free, or null when unknown. */
  listModels(signal?: AbortSignal): Promise<DiscoveredModel[] | null>;
}

export interface DiscoveredModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  tools?: boolean;
}

// ─── Provider errors ─────────────────────────────────────────

export type ErrorKind =
  | "rate_limited"
  | "auth"
  | "payment_required"
  | "model_missing"
  | "bad_request"
  | "too_large"
  | "timeout"
  | "unavailable"
  | "cancelled";

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly provider: ProviderName,
    public readonly kind: ErrorKind,
    public readonly statusCode?: number,
    public readonly retryAfterMs?: number,
    /** Set when a rate-limit error reveals the daily request allowance. */
    public readonly dailyLimit?: number,
    /** A rate limit on this one model, not on the whole account. */
    public readonly modelOnly = false,
  ) {
    super(message);
    this.name = "ProviderError";
  }

  /**
   * Next.js bundles the startup hook and the routes separately, so this class
   * can exist twice in one server. Compare by shape, not by identity, or a
   * rate limit raised in one bundle looks like an unknown error in the other.
   */
  static [Symbol.hasInstance](value: unknown): boolean {
    return value instanceof Error && value.name === "ProviderError" && "kind" in value;
  }
}

// ─── Classification and routing ──────────────────────────────

export interface ClassificationResult {
  taskType: TaskType;
  confidence: number;
  method: "rules" | "llm" | "hybrid" | "manual";
}

export interface RoutingCandidate {
  provider: ProviderName;
  model: string;
  weight: number;
}

export interface Policy {
  taskType: TaskType;
  priority: PriorityMode;
  candidates: RoutingCandidate[];
}

export interface EvidenceSummary {
  trials: number;
  passes: number;
  /** Estimated pass rate: evidence blended with the model's starting estimate. */
  estimate: number;
  avgLatencyMs: number | null;
}

export interface RankedCandidate {
  provider: ProviderName;
  model: string;
  name: string;
  score: number;
  evidence: EvidenceSummary;
  remainingToday: number | null;
}

export interface SkippedCandidate {
  provider: ProviderName;
  model: string;
  reason: string;
}

export interface RoutingDecision {
  taskType: TaskType;
  classifierMode: ClassificationResult["method"];
  classifierConfidence: number;
  priority: PriorityMode;
  mode: "evidence" | "policy" | "pinned";
  reason: string;
  ranked: RankedCandidate[];
  skipped: SkippedCandidate[];
}

// ─── Verification ────────────────────────────────────────────

export interface VerifySpec {
  /** auto: check what can be checked. strict: also hold streams until checked. */
  mode: "auto" | "strict" | "off";
  /** JavaScript assertions run against the generated code in a sandbox. */
  tests?: string;
  /** Require JSON, optionally matching this JSON Schema. */
  json?: boolean;
  jsonSchema?: unknown;
  /** Text the answer has to contain (case-insensitive). */
  contains?: string[];
}

export interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

export interface Verification {
  status: "passed" | "failed" | "unchecked";
  checks: CheckResult[];
}

export interface Attempt {
  provider: ProviderName;
  model: string;
  outcome: "answered" | "failed_check" | ErrorKind;
  latencyMs: number;
  detail: string;
}

// ─── Circuit breaker ─────────────────────────────────────────

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerStatus {
  provider: ProviderName;
  state: CircuitState;
  failureCount: number;
  lastFailureAt: number | null;
  nextRetryAt: number | null;
}

/** Flatten OpenAI-style message content to plain text. */
/** All the text in a conversation: instructions, documents and earlier turns. */
export const conversationText = (messages: Message[]) =>
  messages.map((message) => messageText(message.content)).filter(Boolean).join("\n\n");

export function messageText(content: Message["content"]): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  return content
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
}
