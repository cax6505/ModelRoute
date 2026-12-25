import { afterEach, describe, expect, it, vi } from "vitest";
import { complete, GatewayError, isSafeSample, LEARN_SETTING, mergeToolCalls, stream, type GatewayEvent } from "@/lib/core/gateway";
import { circuitBreaker } from "@/lib/core/circuit-breaker";
import { providerRegistry } from "@/lib/providers/registry";
import { setStore } from "@/lib/store";
import { ProviderError } from "@/lib/core/types";
import { failure, FakeProvider, setup } from "../helpers/fakes";

const BIG = "openai/gpt-oss-120b";
const ask = (content: string) => ({ messages: [{ role: "user" as const, content }] });
const collect = async (events: AsyncGenerator<GatewayEvent>) => {
  let text = "";
  let done;
  for await (const event of events) {
    if (event.type === "delta") text += event.content ?? "";
    else done = event.result;
  }
  return { text, done };
};

afterEach(() => {
  providerRegistry.override(null);
  setStore(null);
});

describe("complete", () => {
  it("answers, logs the request and counts the quota", async () => {
    const store = await setup([new FakeProvider("groq", { [BIG]: "Paris" })]);
    const result = await complete({ ...ask("What is the capital of France?"), pinned: `groq/${BIG}` });
    expect(result).toMatchObject({ content: "Paris", status: "success" });
    const [log] = await store.listRequests();
    expect(log).toMatchObject({ id: result.id, model: BIG, promptText: null, responseText: null });
    const usage = [...(await store.getUsage(0)).entries()].find(([key]) => key.includes("|day"))!;
    expect(usage[1]).toMatchObject({ requests: 1, tokens: 15 });
  });

  it("moves on when a model is rate limited, and remembers it", async () => {
    const limited = failure("groq", "rate_limited", { retryAfterMs: 60_000 });
    const groq = new FakeProvider("groq", { [BIG]: limited, "qwen/qwen3.8-27b": limited, "openai/gpt-oss-20b": limited });
    const store = await setup([groq, new FakeProvider("ovh", {})]);
    const result = await complete(ask("Tell me something useful"));
    expect(result.status).toBe("fallback");
    expect(result.attempts[0]).toMatchObject({ outcome: "rate_limited" });
    const model = result.attempts[0].model;
    expect((await store.listModelStates()).get(`groq/${model}`)?.blockedUntil).toBeGreaterThan(Date.now());
    const triedModel = () => groq.calls.filter((call) => call.model === model).length;
    const calls = triedModel();
    await complete(ask("Tell me something useful again"));
    expect(triedModel()).toBe(calls);
  });

  it("drops a provider at once when its key is rejected", async () => {
    const auth = failure("groq", "auth");
    const groq = new FakeProvider("groq", { [BIG]: auth, "qwen/qwen3.8-27b": auth, "openai/gpt-oss-20b": auth });
    await setup([groq, new FakeProvider("ovh", {})]);
    expect((await complete(ask("Tell me something useful"))).provider).toBe("ovh");
    expect(groq.calls).toHaveLength(1);
  });

  it("checks extracted values against the whole conversation", async () => {
    const store = await setup([new FakeProvider("groq", { [BIG]: '{"invoice":"INV-7781","total":1280}' })]);
    const result = await complete({
      messages: [
        { role: "system", content: "Document: invoice INV-7781, total 1280." },
        { role: "user", content: "Extract the invoice number and total as JSON" },
      ],
      taskHint: "extraction",
      pinned: `groq/${BIG}`,
    });
    expect(result.verification.status).toBe("passed");
    expect((await store.listEvidence())[0]).toMatchObject({ passes: 1, trials: 1 });
  });

  it("keeps using a provider when only one of its models is busy upstream", async () => {
    const openrouter = new FakeProvider("openrouter", {});
    const store = await setup([openrouter]);
    const [busy] = (await complete(ask("Tell me something useful"))).decision.ranked;
    const limited = new ProviderError("busy", "openrouter", "rate_limited", 429, 60_000, undefined, true);
    providerRegistry.override([new FakeProvider("openrouter", { [busy.model]: limited })]);
    const result = await complete(ask("Tell me something useful"));
    expect(result.attempts.map((attempt) => attempt.outcome)).toEqual(["rate_limited", "answered"]);
    const states = await store.listModelStates();
    expect(states.get("openrouter/*")?.blockedUntil ?? null).toBeNull();
    expect(states.get(`openrouter/${busy.model}`)?.blockedUntil).toBeGreaterThan(Date.now());
  });

  it("does not ask a model that is out of quota to classify", async () => {
    vi.stubEnv("CLASSIFIER_MODE", "llm");
    const groq = new FakeProvider("groq", {});
    const store = await setup([groq]);
    await store.blockModel("groq/*", Date.now() + 60_000, "Out");
    await expect(complete(ask("Hello"))).rejects.toMatchObject({ code: "no_capacity" });
    expect(groq.calls).toHaveLength(0);
    vi.unstubAllEnvs();
  });

  it("files a request with code tests as code, whatever the prompt sounds like", async () => {
    const store = await setup([new FakeProvider("groq", { [BIG]: '{"city":"Pune"}' })]);
    const verify = { mode: "auto" as const, tests: "assert(true)" };
    const prompt = ask("Extract the city as JSON: I live in Pune.");
    expect((await complete({ ...prompt, pinned: `groq/${BIG}`, verify })).decision.taskType).toBe("code_generation");
    expect((await store.listEvidence()).some((row) => row.taskType === "extraction")).toBe(false);
    const off = await complete({ ...prompt, pinned: `groq/${BIG}`, verify: { ...verify, mode: "off" } });
    expect(off.decision.taskType).toBe("extraction");
  });

  it("tries another model when a check fails, and records both results", async () => {
    const tests = "assertEqual(add(2, 3), 5)";
    const wrong = "```js\nfunction add(a, b) { return a - b }\n```";
    const right = "```js\nfunction add(a, b) { return a + b }\n```";
    const store = await setup([new FakeProvider("groq", { [BIG]: wrong, "qwen/qwen3.8-27b": wrong, "openai/gpt-oss-20b": wrong }), new FakeProvider("cloudflare", { "@cf/openai/gpt-oss-120b": right })]);
    const result = await complete({ ...ask("Write a JavaScript function add"), verify: { mode: "strict", tests } });
    expect(result.verification.status).toBe("passed");
    expect(result.attempts.map((attempt) => attempt.outcome)).toEqual(["failed_check", "answered"]);
    const evidence = await store.listEvidence();
    expect(evidence.map((row) => [row.provider, row.passes])).toEqual(expect.arrayContaining([["groq", 0], ["cloudflare", 1]]));
  });

  it("returns the best answer, marked as failed, when none pass", async () => {
    const reply = "not json";
    await setup([new FakeProvider("groq", { [BIG]: reply, "qwen/qwen3.8-27b": reply, "openai/gpt-oss-20b": reply })]);
    const result = await complete({ ...ask("Give me data"), responseFormat: { type: "json_object" } });
    expect(result.content).toBe(reply);
    expect(result.verification.status).toBe("failed");
    expect(result.attempts).toHaveLength(3);
  });

  it("reports the caller's mistake as a 400 without trying everything", async () => {
    const bad = failure("groq", "bad_request");
    const groq = new FakeProvider("groq", { [BIG]: bad, "qwen/qwen3.8-27b": bad, "openai/gpt-oss-20b": bad });
    const store = await setup([groq]);
    await expect(complete(ask("hello"))).rejects.toMatchObject({ status: 400 });
    expect(groq.calls).toHaveLength(2);
    expect((await store.listRequests())[0]).toMatchObject({ status: "error" });
  });

  it("explains itself when nothing is available", async () => {
    await setup([new FakeProvider("groq", {})]);
    await expect(complete({ ...ask("hi"), pinned: "ovh/Qwen3.8-27B" })).rejects.toBeInstanceOf(GatewayError);
  });

  it("learns a daily limit and stays away until the reset", async () => {
    const limited = failure("gemini", "rate_limited", { dailyLimit: 20 });
    const store = await setup([new FakeProvider("gemini", { "gemini-3.8-flash": limited }), new FakeProvider("ovh", {})]);
    await complete({ ...ask("hi there"), pinned: "gemini/gemini-3.8-flash" }).catch(() => undefined);
    const state = (await store.listModelStates()).get("gemini/gemini-3.8-flash");
    expect(state).toMatchObject({ dailyLimit: 20, blockReason: "Free quota for today is used up" });
  });
});

describe("stream", () => {
  it("streams the answer and finishes with a receipt", async () => {
    const store = await setup([new FakeProvider("groq", { [BIG]: "one two three" })]);
    const { text, done } = await collect((await stream({ ...ask("hi"), pinned: `groq/${BIG}` })).events);
    expect(text).toBe("one two three");
    expect(done).toMatchObject({ content: "one two three", inputTokens: 10 });
    expect(await store.listRequests()).toHaveLength(1);
  });

  it("switches model before anything has been shown", async () => {
    await setup([new FakeProvider("groq", { [BIG]: failure("groq", "unavailable"), "qwen/qwen3.8-27b": "", "openai/gpt-oss-20b": "" }), new FakeProvider("ovh", {})]);
    const source = await stream(ask("Tell me something useful"));
    expect(source.provider).toBe("ovh");
    expect((await collect(source.events)).text).toBe("ok");
  });

  it("holds the answer back in strict mode until it passes", async () => {
    await setup([new FakeProvider("groq", { [BIG]: "nope", "qwen/qwen3.8-27b": "nope", "openai/gpt-oss-20b": "nope" }), new FakeProvider("ovh", { "Qwen3.8-27B": "{}" })]);
    const source = await stream({ ...ask("data please"), verify: { mode: "strict", json: true } });
    const { text, done } = await collect(source.events);
    expect(text).toBe("{}");
    expect(done?.verification.status).toBe("passed");
  });

  it("stops the provider and logs it when the reader leaves", async () => {
    const store = await setup([new FakeProvider("groq", { [BIG]: "a b c d e f" })]);
    const source = await stream({ ...ask("hi"), pinned: `groq/${BIG}` });
    await source.events.next();
    await source.events.return(undefined);
    expect((await store.listRequests())[0]).toMatchObject({ status: "error", error: "The request was cancelled." });
  });
});

describe("samples", () => {
  it("keeps prompts only after opting in, and never secrets", async () => {
    const store = await setup([new FakeProvider("groq", {})]);
    await complete(ask("Tell me something useful"));
    expect(await store.listSamples()).toHaveLength(0);
    await store.setSetting(LEARN_SETTING, "on");
    await complete(ask("Tell me something useful"));
    await complete(ask("Tell me something useful"));
    await complete(ask("My key is gsk_abcdefghijklmnopqrstuvwxyz123456, is it safe?"));
    expect(await store.listSamples()).toHaveLength(1);
    expect(isSafeSample([{ role: "user", content: "password: hunter22" }])).toBe(false);
  });
});

describe("mergeToolCalls", () => {
  it("joins streamed fragments by index", () => {
    expect(
      mergeToolCalls([
        { index: 0, id: "a", type: "function", function: { name: "f", arguments: '{"x"' } },
        { index: 1, id: "b", type: "function", function: { name: "g", arguments: "{}" } },
        { index: 0, function: { arguments: ":1}" } },
      ]),
    ).toEqual([
      { id: "a", type: "function", function: { name: "f", arguments: '{"x":1}' } },
      { id: "b", type: "function", function: { name: "g", arguments: "{}" } },
    ]);
  });
});

describe("recovery after an outage", () => {
  const breakAndCool = () => {
    for (let i = 0; i < 5; i++) circuitBreaker.recordFailure("groq");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31_000 });
  };
  afterEach(() => vi.useRealTimers());

  it("gives the recovery request back when a reader leaves before reading", async () => {
    const store = await setup([new FakeProvider("groq", { [BIG]: "Hello there" })]);
    breakAndCool();
    const opened = await stream({ ...ask("Hello"), pinned: `groq/${BIG}` });
    expect(circuitBreaker.canTry("groq")).toBe(false);
    await opened.cancel();
    await opened.cancel();
    expect(circuitBreaker.canTry("groq")).toBe(true);
    expect(await store.listRequests()).toMatchObject([{ status: "error" }]);
    expect((await collect(opened.events)).text).toBe("");
  });

  it("does not lose the recovery request when the database fails", async () => {
    const store = await setup([new FakeProvider("groq", {})]);
    breakAndCool();
    vi.spyOn(store, "addUsage").mockRejectedValueOnce(new Error("database gone"));
    await expect(complete({ ...ask("Hello"), pinned: `groq/${BIG}` })).rejects.toBeInstanceOf(GatewayError);
    vi.setSystemTime(Date.now() + 61_000);
    expect(circuitBreaker.canTry("groq")).toBe(true);
  });

  it("hands out a new recovery request when one is lost", () => {
    circuitBreaker.reset("groq");
    breakAndCool();
    expect(circuitBreaker.isAvailable("groq")).toBe(true);
    expect(circuitBreaker.isAvailable("groq")).toBe(false);
    vi.setSystemTime(Date.now() + 61_000);
    expect(circuitBreaker.isAvailable("groq")).toBe(true);
    circuitBreaker.reset("groq");
  });
});

describe("saved prompts", () => {
  it.each([
    "use nvapi-abcdefghijklmnopqrstuvwx",
    "github_pat_11ABCDEFG0123456789abcdef",
    "hf_abcdefghijklmnopqrstuvwxyz",
    "my password is hunter2!",
    "connect to postgres://admin:s3cret@db.example.com/app",
    "Authorization: Bearer abcdef0123456789abcdef",
    "api key: 12345678",
  ])("leaves out %s", (content) => {
    expect(isSafeSample([{ role: "user", content }])).toBe(false);
  });

  it("keeps ordinary prompts that only mention secrets or links", () => {
    for (const content of ["Write a password validator in JavaScript", "Summarize https://example.com/a:b", "Explain token limits"]) {
      expect(isSafeSample([{ role: "user", content }])).toBe(true);
    }
  });
});
