import { describe, expect, it, vi } from "vitest";
import { classifyError, dailyLimitFrom, OpenAICompatibleProvider, parseDuration } from "@/lib/providers/openai-compatible";
import { CATALOG, isFreeModel, PROVIDERS } from "@/lib/providers/catalog";
import { parseOpenRouterModels, ProviderRegistry } from "@/lib/providers/registry";
import { ProviderError, type StreamChunk } from "@/lib/core/types";
import { FakeProvider } from "../helpers/fakes";

const provider = (respond: (init: RequestInit) => Response | Promise<Response>) => {
  const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => respond(init!));
  return {
    fetcher,
    client: new OpenAICompatibleProvider(
      { name: "groq", baseUrl: "https://x.test/v1", apiKey: "k" },
      fetcher as unknown as typeof fetch,
    ),
  };
};
const request = { model: "openai/gpt-oss-20b", messages: [{ role: "user" as const, content: "hi" }] };
const caught = async (promise: Promise<unknown>) =>
  promise.then(() => { throw new Error("should fail"); }, (error: ProviderError) => error);

describe("free-only guarantee", () => {
  it("refuses to send a request to a paid model", async () => {
    const { client, fetcher } = provider(() => Response.json({}));
    const error = await caught(client.complete({ ...request, model: "gpt-5-pro" }));
    expect(error.kind).toBe("bad_request");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("accepts only free OpenRouter ids", () => {
    expect(isFreeModel("openrouter", "z-ai/glm-5.3:free")).toBe(true);
    expect(isFreeModel("openrouter", "z-ai/glm-5.3")).toBe(false);
    expect(isFreeModel("gemini", "gemini-4-carbon")).toBe(false);
  });

  it("has a consistent catalog", () => {
    const ids = CATALOG.map((model) => `${model.provider}/${model.id}`);
    expect(new Set(ids).size).toBe(ids.length);
    for (const model of CATALOG) {
      expect(isFreeModel(model.provider, model.id)).toBe(true);
      expect(PROVIDERS[model.provider]).toBeDefined();
    }
  });

  it("discovers only free text models", () => {
    const base = { architecture: { modality: "text->text" }, supported_parameters: ["tools"] };
    const free = { prompt: "0", completion: "0" };
    const found = parseOpenRouterModels([
      { ...base, id: "a/b:free", name: "B (free)", pricing: free },
      { ...base, id: "~a/latest:free", pricing: free },
      { ...base, id: "paid/x", pricing: { prompt: "0.1", completion: "0" } },
      { id: "music/y:free", pricing: free, architecture: { modality: "text->text+audio" } },
    ]);
    expect(found).toEqual([{ id: "a/b:free", name: "B", contextWindow: undefined, maxOutputTokens: undefined, tools: true }]);
  });
});

describe("OpenAICompatibleProvider", () => {
  it("reconnects once when the connection breaks before a reply", async () => {
    const broken = () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    };
    let calls = 0;
    const flaky = provider(() =>
      ++calls === 1
        ? broken()
        : Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
    );
    const ask = { model: "openai/gpt-oss-20b", messages: [{ role: "user" as const, content: "hi" }] };
    expect((await flaky.client.complete(ask)).content).toBe("ok");

    const dead = provider(broken);
    await expect(dead.client.complete(ask)).rejects.toMatchObject({
      kind: "unavailable",
      message: "Could not reach the provider (ECONNRESET)",
    });
    expect(dead.fetcher).toHaveBeenCalledTimes(2);
  });

  it("reads answers, tool calls and quota headers", async () => {
    const call = { id: "1", type: "function", function: { name: "f", arguments: "{}" }, extra_content: { sig: "s" } };
    const { client } = provider(() =>
      Response.json(
        { choices: [{ message: { content: null, tool_calls: [call] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 3, completion_tokens: 4 } },
        { headers: { "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "99" } },
      ),
    );
    const response = await client.complete(request);
    expect(response.toolCalls).toEqual([call]);
    expect(response.rate).toEqual({ limitRequests: 100, remainingRequests: 99 });
    expect(response.outputTokens).toBe(4);
  });

  it("streams across awkward chunk boundaries", async () => {
    const text =
      'data: {"choices":[{"delta":{"content":"Héllo "}}]}\r\n\r\n: ping\n\ndata: {"choices":[{"delta":{"content":"world"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":2}}\n\ndata: [DONE]';
    const bytes = new TextEncoder().encode(text);
    const { client } = provider(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
              controller.close();
            },
          }),
        ),
    );
    const chunks: StreamChunk[] = [];
    for await (const chunk of client.stream(request)) chunks.push(chunk);
    expect(chunks.map((chunk) => chunk.content ?? "").join("")).toBe("Héllo world");
    expect(chunks.at(-1)?.usage).toEqual({ inputTokens: 1, outputTokens: 2 });
  });

  it("reports errors sent inside a stream", async () => {
    const { client } = provider(() => new Response('data: {"error":{"message":"overloaded","code":503}}\n\n'));
    expect((await caught(client.stream(request).next())).kind).toBe("unavailable");
  });

  it("times out, and tells a timeout from a cancellation", async () => {
    const hang = (init: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init.signal!.addEventListener("abort", () => reject(new DOMException("x", "AbortError"))),
      );
    const { client } = provider(hang);
    expect((await caught(client.complete({ ...request, timeoutMs: 20 }))).kind).toBe("timeout");
    const controller = new AbortController();
    const pending = caught(client.complete({ ...request, signal: controller.signal }));
    controller.abort();
    expect((await pending).kind).toBe("cancelled");
  });

  it("understands Gemini's error array and learns the daily limit from it", async () => {
    const body = [{ error: { code: 429, message: "Quota exceeded", details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaDimensions: { location: "global", model: "m" }, quotaValue: "20" }] }, { retryDelay: "36s" }] } }];
    const { client } = provider(() => Response.json(body, { status: 429 }));
    const error = await caught(client.complete(request));
    expect(error).toMatchObject({ kind: "rate_limited", dailyLimit: 20, retryAfterMs: 36_000 });
    expect(dailyLimitFrom('{"quotaId":"RequestsPerMinute","quotaValue":"5"}')).toBeUndefined();
  });

  it("tells one busy OpenRouter model from a used-up account", async () => {
    const limited = (error: object) => provider(() => Response.json({ error: { code: 429, ...error } }, { status: 429 })).client;
    const upstream = { message: "Provider returned error", metadata: { raw: "x is temporarily rate-limited upstream" } };
    expect(await caught(limited(upstream).complete(request))).toMatchObject({ kind: "rate_limited", modelOnly: true });
    const account = { message: "Rate limit exceeded: free-models-per-day" };
    expect(await caught(limited(account).complete(request))).toMatchObject({ kind: "rate_limited", modelOnly: false });
    expect(classifyError(403, "x requires moderation. Your input was flagged")).toBe("bad_request");
    expect(classifyError(403, "Your API key was reported as leaked")).toBe("auth");
  });

  it.each([
    [["<th", "ink>hm", "m</thi", "nk>\n", "\n{\"a\"", ":1}"], '{"a":1}'],
    [["  <think>x</think>yes"], "yes"],
    [["<b>bold</b>", " text"], "<b>bold</b> text"],
    [["<", "3"], "<3"],
    [["<think>never closed"], "<think>never closed"],
    [["a <think>b</think>"], "a <think>b</think>"],
  ])("hides thinking in streams the same way as in whole answers: %#", async (pieces, expected) => {
    const lines = pieces.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
    const streamed = provider(() => new Response(lines.join("") + "data: [DONE]\n\n")).client;
    let text = "";
    for await (const chunk of streamed.stream(request)) text += chunk.content ?? "";
    expect(text).toBe(expected);
    const whole = provider(() => Response.json({ choices: [{ message: { content: pieces.join("") } }] })).client;
    expect((await whole.complete(request)).content).toBe(expected);
  });

  it("classifies errors and parses durations", () => {
    expect(classifyError(400, "API key not valid. Please pass a valid API key.")).toBe("auth");
    expect(classifyError(400, "The model `x` has been decommissioned")).toBe("model_missing");
    expect(classifyError(402, "Insufficient credits")).toBe("payment_required");
    expect(classifyError(400, "messages.0.role is invalid")).toBe("bad_request");
    expect(parseDuration("14m24s")).toBe(864_000);
    expect(parseDuration("1.98s")).toBe(1980);
    expect(parseDuration("250ms")).toBe(250);
    expect(parseDuration("7")).toBe(7000);
  });
});

describe("model lists", () => {
  const setUp = () => {
    const groq = new FakeProvider("groq", {});
    const ids = CATALOG.filter((model) => model.provider === "groq").map(({ id }) => ({ id }));
    const list = vi.fn(async () => ids as { id: string }[]);
    Object.assign(groq, { listModels: list });
    const registry = new ProviderRegistry();
    registry.override([groq]);
    return { registry, list, ids };
  };

  it("asks once when several callers need the list together", async () => {
    const { registry, list, ids } = setUp();
    const [models, retired] = await Promise.all([registry.availableModels(), registry.retiredModels()]);
    expect(models).toHaveLength(ids.length);
    expect(retired).toEqual([]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("keeps using an old list while a new one is fetched", async () => {
    vi.useFakeTimers();
    try {
      const { registry, list, ids } = setUp();
      await registry.availableModels();
      vi.advanceTimersByTime(61 * 60_000);
      let answer: (models: { id: string }[]) => void = () => undefined;
      list.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      expect(await registry.availableModels()).toHaveLength(ids.length);
      answer(ids.slice(1));
      await vi.advanceTimersByTimeAsync(0);
      expect(await registry.availableModels()).toHaveLength(ids.length - 1);
      expect(list).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("recognises a ProviderError from another copy of the module", async () => {
  vi.resetModules();
  const copy = await import("@/lib/core/types");
  expect(copy.ProviderError).not.toBe(ProviderError);
  expect(new copy.ProviderError("slow down", "groq", "rate_limited", 429) instanceof ProviderError).toBe(true);
  expect(new Error("other") instanceof ProviderError).toBe(false);
});
