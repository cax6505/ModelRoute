/**
 * POST /v1/chat/completions: works with any OpenAI client. Supports tools,
 * structured outputs, streaming and multi-turn chats.
 *
 * model: "auto" (or "auto:fast", "auto:quality", "auto:cheap"), or an exact
 * "provider/model" from GET /v1/models. Any other name is treated as "auto"
 * so clients with a fixed model name still work.
 */

import { fullReceipt } from "@/lib/api/receipt";
import {
  checkPromptLength,
  HttpError,
  once,
  openAIErrorResponse,
  readBody,
  requireCaller,
  sseResponse,
} from "@/lib/api/http";
import {
  complete,
  GatewayError,
  stream,
  type GatewayInput,
  type GatewayStream,
} from "@/lib/core/gateway";
import {
  PRIORITY_MODES,
  PROVIDER_NAMES,
  type Message,
  type PriorityMode,
  type ToolCall,
} from "@/lib/core/types";
import { isFreeModel } from "@/lib/providers/catalog";
import { ChatCompletionSchema } from "@/lib/schemas";

export const maxDuration = 60;

function readModel(model: string): { pinned?: string; priority?: PriorityMode } {
  const mode = model.match(/^auto:(\w+)$/)?.[1];
  if (mode && (PRIORITY_MODES as readonly string[]).includes(mode)) {
    return { priority: mode as PriorityMode };
  }
  const slash = model.indexOf("/");
  const provider = PROVIDER_NAMES.find((name) => name === model.slice(0, slash));
  // "openrouter/free" names both the model and its provider.
  if (model === "openrouter/free") return { pinned: "openrouter/openrouter/free" };
  if (!provider) return {};
  if (!isFreeModel(provider, model.slice(slash + 1))) {
    throw new HttpError(
      404,
      "model_not_found",
      `${model} is not on the free list. GET /v1/models lists what you can use.`,
    );
  }
  return { pinned: model };
}

export async function POST(request: Request) {
  try {
    const { auth, headers } = await requireCaller(request);
    const body = await readBody(request, ChatCompletionSchema);
    const { pinned, priority } = readModel(body.model);
    const input: GatewayInput = {
      messages: body.messages.map((message) => ({
        ...message,
        content: message.content ?? null,
      })) as Message[],
      priority: body.priority ?? priority ?? "quality",
      pinned,
      verify: body.verify,
      maxTokens: body.max_completion_tokens ?? body.max_tokens ?? undefined,
      temperature: body.temperature ?? undefined,
      topP: body.top_p ?? undefined,
      stop: body.stop ?? undefined,
      seed: body.seed ?? undefined,
      tools: body.tools ?? undefined,
      toolChoice: body.tool_choice ?? undefined,
      responseFormat: body.response_format ?? undefined,
      keyId: auth.keyId,
      signal: request.signal,
    };
    checkPromptLength(input);

    const idempotencyKey =
      body.idempotency_key ?? request.headers.get("idempotency-key") ?? undefined;

    if (body.stream) {
      if (body.idempotency_key) {
        throw new HttpError(400, "invalid_request", "Idempotency keys only work without streaming.");
      }
      const source = await stream(input);
      return sseResponse(
        chunks(source, Boolean(body.stream_options?.include_usage)),
        source,
        headers,
      );
    }

    const { value, replayed } = await once(
      idempotencyKey,
      auth.keyId ?? "owner",
      body,
      async () => {
        const result = await complete(input);
        return {
          id: `chatcmpl-${result.id}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: `${result.provider}/${result.model}`,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: result.content || (result.toolCalls ? null : ""),
                ...(result.toolCalls ? { tool_calls: withIds(result.toolCalls) } : {}),
              },
              logprobs: null,
              finish_reason: result.finishReason,
            },
          ],
          usage: usage(result.inputTokens, result.outputTokens),
          modelroute: fullReceipt(result),
        };
      },
    );
    return Response.json(value, {
      headers: { ...headers, ...(replayed ? { "Idempotent-Replay": "true" } : {}) },
    });
  } catch (error) {
    return openAIErrorResponse(error);
  }
}

const usage = (input: number, output: number) => ({
  prompt_tokens: input,
  completion_tokens: output,
  total_tokens: input + output,
});

/** Clients rely on every tool call having an id and a type. */
const withIds = (calls: ToolCall[]) =>
  calls.map((call, index) => ({
    ...call,
    id: call.id || `call_${index}_${crypto.randomUUID().slice(0, 8)}`,
    type: call.type ?? "function",
  }));

async function* chunks(
  source: GatewayStream,
  includeUsage: boolean,
): AsyncGenerator<string> {
  const base = {
    id: `chatcmpl-${source.id}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: `${source.provider}/${source.model}`,
  };
  const send = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
  const choice = (delta: object, finish: string | null = null) =>
    send({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] });

  yield choice({ role: "assistant", content: "" });
  let calls = 0;
  try {
    for await (const item of source.events) {
      if (item.type === "delta") {
        if (item.content) yield choice({ content: item.content });
        if (item.toolCalls?.length) {
          const fragments = item.toolCalls.map((call) => {
            // Some providers send whole calls without an index or id.
            const starts = Boolean(call.function?.name);
            const index = call.index ?? (starts ? calls : Math.max(0, calls - 1));
            if (!starts) return { ...call, index };
            calls = Math.max(calls, index + 1);
            return { ...withIds([call])[0], index };
          });
          yield choice({ tool_calls: fragments });
        }
      } else {
        const { result } = item;
        yield send({
          ...base,
          choices: [{ index: 0, delta: {}, finish_reason: result.finishReason }],
          modelroute: fullReceipt(result),
        });
        if (includeUsage) {
          yield send({
            ...base,
            choices: [],
            usage: usage(result.inputTokens, result.outputTokens),
          });
        }
      }
    }
  } catch (error) {
    yield send({
      error: {
        message:
          error instanceof GatewayError ? error.message : "The answer was interrupted.",
        type: "server_error",
        code: error instanceof GatewayError ? error.code : "internal_error",
      },
    });
  } finally {
    await source.cancel();
  }
  yield "data: [DONE]\n\n";
}
