import { z } from "zod";
import { PRIORITY_MODES, PROVIDER_NAMES, TASK_TYPES } from "@/lib/core/types";

/** Validation for everything that crosses the API boundary. */

/** A literal with its own message, which z.literal ignores in Zod 3. */
const only = <T extends string | number>(value: T, message: string) =>
  z.literal(value, { errorMap: () => ({ message }) });

const TestCode = z.string().min(1).max(20_000);

export const VerifySchema = z
  .object({
    mode: z.enum(["auto", "strict", "off"]).default("auto"),
    tests: TestCode.optional(),
    json: z.boolean().optional(),
    jsonSchema: z.record(z.unknown()).optional(),
    contains: z.array(z.string().min(1).max(500)).max(20).optional(),
  })
  .strict();

/**
 * Other part types, such as files, are refused because some providers charge
 * to process them even when the model itself is free.
 */
const ContentPartSchema = z
  .object({
    type: z.enum(["text", "image_url", "input_audio"], {
      message: "Only text, image_url and input_audio parts are supported",
    }),
  })
  .passthrough();

/** Providers' own tools, such as web search, can cost money. */
const ToolSchema = z.object({
  type: only("function", "Only function tools are supported, because providers can charge for their own tools"),
  function: z.object({ name: z.string().min(1) }).passthrough(),
});

const ToolCallSchema = z
  .object({
    id: z.string().optional(),
    type: z.string().optional(),
    function: z
      .object({ name: z.string().optional(), arguments: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const MessageSchema = z.object({
  role: z.enum(["system", "developer", "user", "assistant", "tool"]),
  content: z.union([z.string(), z.array(ContentPartSchema)]).nullish(),
  name: z.string().optional(),
  tool_calls: z.array(ToolCallSchema).optional(),
  tool_call_id: z.string().optional(),
});

const Messages = z
  .array(MessageSchema)
  .min(1)
  .refine(
    (messages) =>
      messages.some((message) => message.role === "user" || message.role === "tool"),
    "At least one user message is required",
  );

const IdempotencyKey = z.string().min(8).max(200);

/** POST /api/route */
export const RouteRequestSchema = z
  .object({
    prompt: z.string().min(1, "Prompt cannot be empty").optional(),
    messages: Messages.optional(),
    taskHint: z.enum(TASK_TYPES).optional(),
    priority: z.enum(PRIORITY_MODES).default("quality"),
    stream: z.boolean().default(false),
    verify: VerifySchema.optional(),
    maxTokens: z.number().int().positive().max(65_536).optional(),
    temperature: z.number().min(0).max(2).optional(),
    idempotencyKey: IdempotencyKey.optional(),
  })
  .refine((body) => Boolean(body.prompt) !== Boolean(body.messages), {
    message: "Send either prompt or messages",
    path: ["prompt"],
  });

/** POST /v1/chat/completions. Unknown OpenAI fields are ignored. */
export const ChatCompletionSchema = z.object({
  model: z.string().max(200).default("auto"),
  messages: Messages,
  stream: z.boolean().nullish(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).passthrough().nullish(),
  max_tokens: z.number().int().positive().nullish(),
  max_completion_tokens: z.number().int().positive().nullish(),
  temperature: z.number().min(0).max(2).nullish(),
  top_p: z.number().min(0).max(1).nullish(),
  stop: z.union([z.string(), z.array(z.string()).max(4)]).nullish(),
  seed: z.number().int().nullish(),
  n: only(1, "Only n=1 is supported").nullish(),
  tools: z.array(ToolSchema).max(128).nullish(),
  tool_choice: z.unknown(),
  response_format: z
    .object({
      type: z.enum(["text", "json_object", "json_schema"]),
      json_schema: z
        .object({
          name: z.string().optional(),
          schema: z.unknown(),
          strict: z.boolean().nullish(),
        })
        .passthrough()
        .optional(),
    })
    .nullish(),
  // ModelRoute extensions
  priority: z.enum(PRIORITY_MODES).optional(),
  verify: VerifySchema.optional(),
  idempotency_key: IdempotencyKey.optional(),
});

export const CreateApiKeySchema = z.object({
  name: z.string().trim().min(1, "Give the key a name").max(100),
  rateLimitRpm: z.number().int().positive().max(1000).default(60),
});

export const PolicySchema = z.object({
  taskType: z.enum(TASK_TYPES),
  priority: z.enum(PRIORITY_MODES),
  candidates: z
    .array(
      z.object({
        provider: z.enum(PROVIDER_NAMES),
        model: z.string().min(1).max(200),
        weight: z.number().min(0).max(100),
      }),
    )
    .min(1)
    .max(20),
});

export const SimulationSchema = z.object({
  prompt: z.string().min(1).max(100_000),
  priority: z.enum(PRIORITY_MODES).default("quality"),
});

export const SaveKeysSchema = z.object({
  provider: z.enum(PROVIDER_NAMES),
  /** null removes the saved key. */
  values: z.record(z.string().trim().max(500)).nullable(),
});

export const FeedbackSchema = z.object({ id: z.string().uuid(), good: z.boolean() });

export const NightShiftActionSchema = z.object({
  action: z.enum(["enable", "disable", "run", "forget-prompts", "reset-evidence"]),
});
