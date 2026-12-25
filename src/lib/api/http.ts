/** Small helpers shared by the route handlers. */

import type { ZodError, ZodTypeAny, z } from "zod";
import { GatewayError, type GatewayInput, type GatewayStream } from "@/lib/core/gateway";
import { logger } from "@/lib/logger";
import {
  addressOf,
  authorizeCaller,
  authorizeOwner,
  authorizeViewer,
  DAY_MS,
  withinRate,
  type AuthResult,
} from "@/lib/middleware/auth";
import { getStore } from "@/lib/store";
import { sha256 } from "@/lib/core/gateway";

const log = logger.child({ component: "api" });
/** Used for the dashboard and for local requests, which have no key. */
const OWNER_RPM = 120;
const MAX_BODY_CHARS = 1_000_000;

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly headers: Record<string, string> = {},
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export function describeIssues(error: ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) =>
      issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
    )
    .join("; ");
}

export async function readBody<T extends ZodTypeAny>(
  request: Request,
  schema: T,
): Promise<z.output<T>> {
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) {
    throw new HttpError(413, "too_large", "The request body is too large.");
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json", "The request body must be valid JSON.");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "invalid_request", describeIssues(parsed.error));
  }
  return parsed.data as z.output<T>;
}

function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof GatewayError) {
    return new HttpError(
      error.status,
      error.code,
      error.message,
      error.retryAfterMs
        ? { "Retry-After": String(Math.ceil(error.retryAfterMs / 1000)) }
        : {},
      error.attempts.length ? { attempts: error.attempts } : undefined,
    );
  }
  log.error("Unhandled error", {
    error: error instanceof Error ? error.message : "Unknown",
  });
  return new HttpError(500, "internal_error", "Something went wrong on the server.");
}

export function errorResponse(error: unknown): Response {
  const { status, code, message, headers, details } = toHttpError(error);
  // 499 is a log-only convention; browsers need a real status.
  return Response.json(
    { error: message, code, ...(details ? { details } : {}) },
    { status: status === 499 ? 400 : status, headers },
  );
}

/** The error shape OpenAI clients expect. */
export function openAIErrorResponse(error: unknown): Response {
  const { status, code, message, headers } = toHttpError(error);
  const type =
    status === 401 || status === 403
      ? "authentication_error"
      : status === 429
        ? "rate_limit_error"
        : status < 500
          ? "invalid_request_error"
          : "server_error";
  return Response.json(
    { error: { message, type, code, param: null } },
    { status: status === 499 ? 400 : status, headers },
  );
}

const guarded =
  (authorize: (request: Request) => AuthResult) =>
  (handler: (request: Request) => Promise<Response>) =>
  async (request: Request): Promise<Response> => {
    try {
      const auth = authorize(request);
      if (!auth.ok) throw new HttpError(auth.status, "unauthorized", auth.error);
      return await handler(request);
    } catch (error) {
      return errorResponse(error);
    }
  };

/** Wrap an endpoint that changes something or shows private data. */
export const ownerRoute = guarded(authorizeOwner);
/** Wrap an endpoint that visitors to a hosted server may use too. */
export const viewerRoute = guarded(authorizeViewer);

/** Visitors share the owner's free limits, so each one gets a small part. */
const VISITOR_RPM = 10;
const VISITOR_RPD = 50;
const ALL_VISITORS_RPM = 30;

async function limitVisitor(request: Request): Promise<Record<string, string>> {
  const address = addressOf(request);
  const minute = await withinRate(`visitor:${address}`, VISITOR_RPM);
  const checks = minute.ok
    ? [
        minute,
        await withinRate("visitors", ALL_VISITORS_RPM),
        await withinRate(`visitor:${address}`, VISITOR_RPD, DAY_MS),
      ]
    : [minute];
  const over = checks.find((check) => !check.ok);
  if (over) {
    throw new HttpError(
      429,
      "rate_limited",
      over === checks[2]
        ? "You have reached today's limit for visitors. Run ModelRoute on your own computer to keep going."
        : "Too many requests just now. Wait a minute and try again.",
      { "Retry-After": String(Math.ceil(over.retryAfterMs / 1000)) },
    );
  }
  return {
    "X-RateLimit-Limit": String(VISITOR_RPM),
    "X-RateLimit-Remaining": String(minute.remaining),
  };
}

export async function requireCaller(
  request: Request,
  options?: { visitors?: boolean },
): Promise<{ auth: Extract<AuthResult, { ok: true }>; headers: Record<string, string> }> {
  const auth = await authorizeCaller(request, options);
  if (!auth.ok) throw new HttpError(auth.status, "unauthorized", auth.error);
  if (auth.method === "visitor") return { auth, headers: await limitVisitor(request) };
  const limit = auth.rpm ?? OWNER_RPM;
  const rate = await withinRate(`caller:${auth.keyId ?? "owner"}`, limit);
  const headers = {
    "X-RateLimit-Limit": String(limit),
    "X-RateLimit-Remaining": String(rate.remaining),
  };
  if (!rate.ok) {
    throw new HttpError(
      429,
      "rate_limited",
      `This key is limited to ${limit} requests a minute.`,
      { ...headers, "Retry-After": String(Math.ceil(rate.retryAfterMs / 1000)) },
    );
  }
  return { auth, headers };
}

export function checkPromptLength(input: GatewayInput): void {
  const limit = Number(process.env.MAX_PROMPT_LENGTH) || 200_000;
  const length = JSON.stringify(input.messages).length;
  if (length > limit) {
    throw new HttpError(
      400,
      "prompt_too_long",
      `The messages are ${length} characters long. The limit is ${limit}.`,
    );
  }
}

/** Run a request once per idempotency key, replaying the first response. */
export async function once<T>(
  key: string | undefined,
  owner: string,
  body: unknown,
  run: () => Promise<T>,
): Promise<{ value: T; replayed: boolean }> {
  if (!key) return { value: await run(), replayed: false };
  const store = await getStore();
  const id = await sha256(`${owner}:${key}`);
  const claim = await store.claimIdempotency(id, await sha256(JSON.stringify(body)));
  if (claim.state === "done") {
    return { value: JSON.parse(claim.response) as T, replayed: true };
  }
  if (claim.state === "pending") {
    throw new HttpError(409, "in_progress", "A request with this idempotency key is still running.", {
      "Retry-After": "5",
    });
  }
  if (claim.state === "mismatch") {
    throw new HttpError(422, "key_reused", "This idempotency key was used for a different request.");
  }
  try {
    const value = await run();
    await store.finishIdempotency(id, JSON.stringify(value));
    return { value, replayed: false };
  } catch (error) {
    await store.finishIdempotency(id, null);
    throw error;
  }
}

/** Server-sent events that stop upstream work when the client disconnects. */
export function sseResponse(
  events: AsyncGenerator<string>,
  source: Pick<GatewayStream, "cancel">,
  headers: Record<string, string> = {},
): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await events.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    async cancel() {
      await events.return(undefined);
      // The events may not have been started, and then clean nothing up.
      await source.cancel();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      ...headers,
    },
  });
}
