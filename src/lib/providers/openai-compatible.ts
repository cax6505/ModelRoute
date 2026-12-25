/**
 * One client for every provider. All supported providers speak the OpenAI
 * chat-completions format, so differences live in a small config object
 * instead of in separate SDKs.
 *
 * SECURITY: keys are only used here, on the server, and never logged.
 */

import {
  ProviderError,
  type CompletionRequest,
  type CompletionResponse,
  type DiscoveredModel,
  type ErrorKind,
  type LLMProvider,
  type ProviderName,
  type RateSignal,
  type StreamChunk,
  type ToolCall,
} from "@/lib/core/types";
import { isFreeModel } from "./catalog";

export interface ProviderConfig {
  name: ProviderName;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  /** Extra fields this provider needs on every request. */
  extraBody?: Record<string, unknown>;
  /** Keep only free entries and convert them to our shape. */
  parseModels?: (data: Record<string, unknown>[]) => DiscoveredModel[];
  /** False when the provider has no usable model list endpoint. */
  canListModels?: boolean;
}

interface WireChoice {
  finish_reason?: string | null;
  message?: { content?: string | null; tool_calls?: ToolCall[] };
  delta?: { content?: string | null; tool_calls?: ToolCall[] };
}

interface WireBody {
  choices?: WireChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string; code?: number | string; metadata?: unknown } | string;
  message?: string;
}

const DEFAULT_TIMEOUT_MS = 45_000;
const RECONNECT_MS = 250;

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name: ProviderName;

  constructor(
    private readonly config: ProviderConfig,
    private readonly fetcher: typeof fetch = (...args) => fetch(...args),
  ) {
    this.name = config.name;
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const startedAt = Date.now();
    const deadline = withDeadline(request.signal, request.timeoutMs);
    try {
      const response = await this.send(request, false, deadline.signal);
      const body = (await response.json()) as WireBody;
      if (body.error || !body.choices?.length) {
        throw this.errorFromBody(response, body);
      }
      const choice = body.choices[0];
      const toolCalls = choice.message?.tool_calls;
      return {
        content: stripThinking(choice.message?.content ?? ""),
        toolCalls: toolCalls?.length ? toolCalls : undefined,
        finishReason:
          choice.finish_reason ?? (toolCalls?.length ? "tool_calls" : "stop"),
        model: request.model,
        provider: this.name,
        inputTokens: body.usage?.prompt_tokens ?? 0,
        outputTokens: body.usage?.completion_tokens ?? 0,
        latencyMs: Date.now() - startedAt,
        rate: rateSignal(response.headers),
      };
    } catch (error) {
      throw this.normalize(error, deadline.timedOut(), request.signal);
    } finally {
      deadline.clear();
    }
  }

  async *stream(request: CompletionRequest): AsyncGenerator<StreamChunk> {
    const deadline = withDeadline(request.signal, request.timeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await this.send(request, true, deadline.signal);
      if (!response.body) {
        throw new ProviderError("Empty stream", this.name, "unavailable", 502);
      }
      const rate = rateSignal(response.headers);
      if (rate) yield { rate };

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      const thinking = hideThinking();
      let buffer = "";
      let ended = false;
      while (!ended) {
        const { done, value } = await reader.read();
        buffer += done
          ? decoder.decode() + "\n"
          : decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          if (payload === "[DONE]") {
            ended = true;
            break;
          }
          const chunk = this.parseChunk(response, payload);
          if (!chunk) continue;
          if (chunk.content) chunk.content = thinking.next(chunk.content) || undefined;
          if (Object.values(chunk).some((item) => item !== undefined)) yield chunk;
        }
        if (done) ended = true;
      }
      const held = thinking.end();
      if (held) yield { content: held };
    } catch (error) {
      throw this.normalize(error, deadline.timedOut(), request.signal);
    } finally {
      deadline.clear();
      // Stops the upstream request when the caller leaves early.
      await reader?.cancel().catch(() => undefined);
    }
  }

  async listModels(signal?: AbortSignal): Promise<DiscoveredModel[] | null> {
    if (this.config.canListModels === false) return null;
    const response = await this.fetcher(`${this.config.baseUrl}/models`, {
      headers: this.headers(),
      signal: signal ?? AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw await this.errorFromResponse(response);
    const body = (await response.json()) as { data?: Record<string, unknown>[] };
    const data = Array.isArray(body.data) ? body.data : [];
    if (this.config.parseModels) return this.config.parseModels(data);
    return data.map((model) => ({
      id: String(model.id).replace(/^models\//, ""),
    }));
  }

  // ─── Internals ─────────────────────────────────────────────

  private headers(): Record<string, string> {
    return {
      ...(this.config.apiKey
        ? { Authorization: `Bearer ${this.config.apiKey}` }
        : {}),
      ...this.config.headers,
    };
  }

  private async send(
    request: CompletionRequest,
    stream: boolean,
    signal: AbortSignal,
  ): Promise<Response> {
    if (!isFreeModel(this.name, request.model)) {
      throw new ProviderError(
        `${request.model} is not on the free list, so it was not called.`,
        this.name,
        "bad_request",
        400,
      );
    }
    const post = () =>
      this.fetcher(`${this.config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { ...this.headers(), "Content-Type": "application/json" },
        body: JSON.stringify({
          model: request.model,
          messages: request.messages,
          max_tokens: request.maxTokens,
          temperature: request.temperature,
          top_p: request.topP,
          stop: request.stop,
          seed: request.seed,
          tools: request.tools?.length ? request.tools : undefined,
          tool_choice: request.tools?.length ? request.toolChoice : undefined,
          response_format: request.responseFormat,
          ...this.config.extraBody,
          ...(stream
            ? { stream: true, stream_options: { include_usage: true } }
            : {}),
        }),
        signal,
      });
    let response: Response;
    try {
      response = await post();
    } catch (error) {
      if (signal.aborted) throw error;
      // The connection broke before any reply, so nothing is answered twice.
      await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS));
      if (signal.aborted) throw error;
      response = await post();
    }
    if (!response.ok) throw await this.errorFromResponse(response);
    return response;
  }

  private parseChunk(response: Response, payload: string): StreamChunk | null {
    let body: WireBody;
    try {
      body = JSON.parse(payload) as WireBody;
    } catch {
      return null;
    }
    if (body.error) throw this.errorFromBody(response, body);
    const choice = body.choices?.[0];
    const chunk: StreamChunk = {};
    if (choice?.delta?.content) chunk.content = choice.delta.content;
    if (choice?.delta?.tool_calls?.length) {
      chunk.toolCalls = choice.delta.tool_calls;
    }
    if (choice?.finish_reason) chunk.finishReason = choice.finish_reason;
    if (body.usage) {
      chunk.usage = {
        inputTokens: body.usage.prompt_tokens ?? 0,
        outputTokens: body.usage.completion_tokens ?? 0,
      };
    }
    return Object.keys(chunk).length ? chunk : null;
  }

  private async errorFromResponse(response: Response): Promise<ProviderError> {
    const text = await response.text().catch(() => "");
    let body: WireBody = {};
    try {
      // Gemini wraps errors in an array.
      const parsed = JSON.parse(text) as WireBody | WireBody[];
      body = (Array.isArray(parsed) ? parsed[0] : parsed) ?? {};
    } catch {
      body = { message: text.slice(0, 200) };
    }
    return this.errorFromBody(response, body, text);
  }

  private errorFromBody(
    response: Response,
    body: WireBody,
    raw = "",
  ): ProviderError {
    const detail =
      typeof body.error === "string" ? { message: body.error } : body.error;
    const code = Number(detail && "code" in detail ? detail.code : NaN);
    const status = response.ok
      ? Number.isInteger(code) && code >= 400
        ? code
        : 502
      : response.status;
    const message =
      detail?.message ?? body.message ?? `Provider returned HTTP ${status}`;
    return new ProviderError(
      message.slice(0, 300),
      this.name,
      classifyError(status, message),
      status,
      retryAfterMs(response.headers, raw),
      status === 429 ? dailyLimitFrom(raw) : undefined,
      status === 429 && isUpstreamLimit(message, detail),
    );
  }

  private normalize(
    error: unknown,
    timedOut: boolean,
    signal?: AbortSignal,
  ): ProviderError {
    if (error instanceof ProviderError) return error;
    if (timedOut) {
      return new ProviderError("Timed out", this.name, "timeout", 408);
    }
    if (signal?.aborted) {
      return new ProviderError("Cancelled", this.name, "cancelled", 499);
    }
    // fetch() hides the real reason in `cause`.
    const cause = (error as { cause?: { code?: string } } | null)?.cause?.code;
    return new ProviderError(
      `Could not reach the provider${cause ? ` (${cause})` : ""}`,
      this.name,
      "unavailable",
    );
  }
}

// ─── Helpers ─────────────────────────────────────────────────

/** Combine the caller's signal with a timeout, and say which one fired. */
function withDeadline(signal?: AbortSignal, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, timeoutMs);
  const forward = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", forward, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => expired,
    clear: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", forward);
    },
  };
}

export function classifyError(status: number, message: string): ErrorKind {
  if (status === 429) return "rate_limited";
  // A 403 can also be about this one request or model, not the key.
  if (status === 403 && /moderation|flagged/i.test(message)) return "bad_request";
  if (status === 403 && /\bmodel\b.{0,80}(blocked|not (allowed|enabled|available))/i.test(message)) {
    return "model_missing";
  }
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "payment_required";
  if (status === 408 || status === 504) return "timeout";
  if (status === 413) return "too_large";
  if (status === 404) return "model_missing";
  if (status === 400) {
    if (/api key not valid|invalid api key/i.test(message)) return "auth";
    if (
      /model.{0,80}(not found|does not exist|not a valid|decommission|deprecated|no longer)/i.test(
        message,
      )
    ) {
      return "model_missing";
    }
    if (/context|too (long|large|many tokens)|maximum.{0,20}tokens/i.test(message)) {
      return "too_large";
    }
    return "bad_request";
  }
  if (status >= 400 && status < 500) return "bad_request";
  return "unavailable";
}

/** Parse "14m24s", "1.98s", "250ms" or plain seconds. */
export function parseDuration(value: string): number | undefined {
  const text = value.trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  const units: Record<string, number> = {
    d: 86_400_000,
    h: 3_600_000,
    m: 60_000,
    s: 1000,
    ms: 1,
  };
  let total = 0;
  let matched = false;
  for (const [, amount, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|d|h|m|s)/g)) {
    total += Number(amount) * units[unit];
    matched = true;
  }
  return matched ? Math.round(total) : undefined;
}

function retryAfterMs(headers: Headers, raw: string): number | undefined {
  const header = headers.get("retry-after");
  if (header) {
    const duration = parseDuration(header);
    if (duration !== undefined) return duration;
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  // OpenRouter reports an epoch timestamp in milliseconds.
  const reset = Number(headers.get("x-ratelimit-reset"));
  if (reset > 1_000_000_000_000) return Math.max(0, reset - Date.now());
  // Gemini: "retryDelay": "36s"
  const delay = raw.match(/"retryDelay"\s*:\s*"([^"]+)"/)?.[1];
  return delay ? parseDuration(delay) : undefined;
}

/** Gemini's 429 body names the exact quota that ran out and its size. */
export function dailyLimitFrom(raw: string): number | undefined {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return undefined;
  }
  let limit: number | undefined;
  // The violations sit at different depths depending on the endpoint.
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object" || limit !== undefined) return;
    const { quotaId, quotaValue } = node as { quotaId?: unknown; quotaValue?: unknown };
    if (/RequestsPerDay/i.test(String(quotaId)) && /^\d+$/.test(String(quotaValue))) {
      limit = Number(quotaValue);
      return;
    }
    Object.values(node).forEach(visit);
  };
  visit(body);
  return limit;
}

/** OpenRouter: the host behind one model is busy. Its other models still work. */
function isUpstreamLimit(message: string, detail: WireBody["error"]): boolean {
  const metadata = typeof detail === "object" ? JSON.stringify(detail.metadata ?? "") : "";
  return /upstream/i.test(`${message} ${metadata}`);
}

/** Groq's request headers describe the daily allowance. */
function rateSignal(headers: Headers): RateSignal | undefined {
  const limit = headers.get("x-ratelimit-limit-requests");
  const remaining = headers.get("x-ratelimit-remaining-requests");
  if (!limit || !remaining) return undefined;
  const signal = {
    limitRequests: Number(limit),
    remainingRequests: Number(remaining),
  };
  return Number.isFinite(signal.limitRequests) &&
    Number.isFinite(signal.remainingRequests)
    ? signal
    : undefined;
}

/** The same as stripThinking, for an answer that arrives in pieces. */
function hideThinking() {
  const open = "<think>";
  let held = "";
  let state: "start" | "thinking" | "trimming" | "answer" = "start";
  return {
    next(text: string): string {
      if (state === "answer") return text;
      held += text;
      if (state === "start") {
        const start = held.trimStart().toLowerCase();
        if (start.startsWith(open)) state = "thinking";
        else if (open.startsWith(start)) return "";
        else state = "answer";
      }
      if (state === "thinking") {
        const end = held.toLowerCase().indexOf("</think>");
        if (end < 0) return "";
        held = held.slice(end + "</think>".length);
        state = "trimming";
      }
      if (state === "trimming") {
        held = held.trimStart();
        if (!held) return "";
        state = "answer";
      }
      const ready = held;
      held = "";
      return ready;
    },
    /** Text that never turned out to be a complete thinking block. */
    end: () => held,
  };
}

/** Some open models put their reasoning in the answer; callers want the answer. */
export function stripThinking(content: string): string {
  return content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, "");
}
