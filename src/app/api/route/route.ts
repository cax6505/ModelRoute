/**
 * POST /api/route: ModelRoute's own endpoint. Returns the answer with its
 * routing receipt, as JSON or as server-sent events.
 */

import { fullReceipt, openingReceipt } from "@/lib/api/receipt";
import {
  checkPromptLength,
  errorResponse,
  HttpError,
  once,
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
import type { Message } from "@/lib/core/types";
import { addressOf } from "@/lib/middleware/auth";
import { RouteRequestSchema } from "@/lib/schemas";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const { auth, headers } = await requireCaller(request, { visitors: true });
    const body = await readBody(request, RouteRequestSchema);
    const input: GatewayInput = {
      messages: (body.messages as Message[] | undefined) ?? [
        { role: "user", content: body.prompt! },
      ],
      priority: body.priority,
      taskHint: body.taskHint,
      verify: body.verify,
      maxTokens: body.maxTokens,
      temperature: body.temperature,
      keyId: auth.keyId,
      untrusted: auth.method === "visitor",
      signal: request.signal,
    };
    checkPromptLength(input);

    if (body.stream) {
      if (body.idempotencyKey) {
        throw new HttpError(400, "invalid_request", "Idempotency keys only work without streaming.");
      }
      const source = await stream(input);
      return sseResponse(events(source), source, headers);
    }

    const { value, replayed } = await once(
      body.idempotencyKey,
      auth.keyId ?? (auth.method === "visitor" ? `visitor:${addressOf(request)}` : "owner"),
      body,
      async () => {
        const result = await complete(input);
        return { content: result.content, routingDecision: fullReceipt(result) };
      },
    );
    return Response.json(value, {
      headers: { ...headers, ...(replayed ? { "Idempotent-Replay": "true" } : {}) },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

const event = (name: string, data: unknown) =>
  `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

async function* events(source: GatewayStream): AsyncGenerator<string> {
  yield event("routing_decision", openingReceipt(source));
  try {
    for await (const item of source.events) {
      if (item.type === "delta") {
        if (item.content) yield event("content", { content: item.content });
      } else {
        yield event("done", fullReceipt(item.result));
      }
    }
  } catch (error) {
    yield event("error", {
      error: error instanceof GatewayError ? error.message : "The answer was interrupted.",
    });
  } finally {
    await source.cancel();
  }
}
