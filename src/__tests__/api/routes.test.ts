import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as chat } from "@/app/api/v1/chat/completions/route";
import { GET as listModels } from "@/app/api/v1/models/route";
import { POST as native } from "@/app/api/route/route";
import { GET as readSession, POST as login } from "@/app/api/dashboard/session/route";
import { GET as listKeys, POST as createKey, DELETE as revokeKey } from "@/app/api/keys/route";
import { PUT as savePolicy, GET as getPolicies } from "@/app/api/rules/route";
import { POST as simulate } from "@/app/api/rules/simulate/route";
import { GET as models } from "@/app/api/models/route";
import { GET as stats } from "@/app/api/stats/route";
import { GET as history } from "@/app/api/history/route";
import { GET as nightshift, POST as nightshiftAction } from "@/app/api/nightshift/route";
import { GET as cron } from "@/app/api/nightshift/cron/route";
import { POST as feedback } from "@/app/api/feedback/route";
import { createSession, isSessionValid } from "@/lib/middleware/auth";
import { providerRegistry } from "@/lib/providers/registry";
import { setStore, type Store } from "@/lib/store";
import { failure, FakeProvider, setup } from "../helpers/fakes";

const BIG = "openai/gpt-oss-120b";
const url = "http://localhost:3000/x";
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", body: JSON.stringify(body), headers: { host: "localhost:3000", ...headers } });
const get = (path = "", headers: Record<string, string> = {}) =>
  new Request(url + path, { headers: { host: "localhost:3000", ...headers } });
const messages = [{ role: "user", content: "hello" }];
const frames = async (response: Response) =>
  (await response.text())
    .split("\n\n")
    .filter((frame) => frame.startsWith("data: ") && !frame.includes("[DONE]"))
    .map((frame) => JSON.parse(frame.slice(6)));

let store: Store;
let groq: FakeProvider;
beforeEach(async () => {
  vi.stubEnv("MODELROUTE_DASHBOARD_API_KEY", "");
  groq = new FakeProvider("groq", { [BIG]: "one two", "qwen/qwen3.8-27b": "one two", "openai/gpt-oss-20b": "one two" });
  store = await setup([groq]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  providerRegistry.override(null);
  setStore(null);
});

describe("OpenAI endpoint", () => {
  it("streams content chunks, a finish reason, usage and [DONE]", async () => {
    const response = await chat(post({ model: `groq/${BIG}`, messages, stream: true, stream_options: { include_usage: true } }));
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const copy = response.clone();
    const chunks = await frames(response);
    expect(chunks.map((chunk) => chunk.choices[0]?.delta?.content ?? "").join("")).toBe("one two");
    expect(chunks.some((chunk) => chunk.choices[0]?.finish_reason === "stop")).toBe(true);
    expect(chunks.at(-1).usage.total_tokens).toBe(15);
    expect((await copy.text()).trim().endsWith("data: [DONE]")).toBe(true);
  });

  it("refuses provider tools and file parts, which can cost money", async () => {
    const tool = await chat(post({ messages, tools: [{ type: "openrouter:web_search" }] }));
    expect(tool.status).toBe(400);
    expect((await tool.json()).error.message).toMatch(/Only function tools/);
    const file = [{ role: "user", content: [{ type: "file", file: { file_data: "x" } }] }];
    expect((await chat(post({ messages: file }))).status).toBe(400);
    expect(groq.calls).toHaveLength(0);
  });

  it("stops the model when the client leaves before reading", async () => {
    for (const [handler, body] of [[chat, { messages, stream: true }], [native, { prompt: "hello", stream: true }]] as const) {
      const response = await handler(post(body));
      await response.body!.cancel();
    }
    expect((await store.listRequests()).map((row) => row.status)).toEqual(["error", "error"]);
  });

  it("passes the whole conversation and tools through untouched", async () => {
    const conversation = [
      { role: "system", content: "Be brief" },
      { role: "user", content: [{ type: "text", text: "weather?" }] },
      { role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "w", arguments: "{}" }, extra_content: { google: 1 } }] },
      { role: "tool", tool_call_id: "1", content: "sunny" },
    ];
    const tools = [{ type: "function", function: { name: "w", parameters: {} } }];
    const response = await chat(post({ model: "gpt-4o", messages: conversation, tools, tool_choice: "auto" }));
    expect(response.status).toBe(200);
    expect(groq.calls[0].messages).toEqual(conversation);
    expect(groq.calls[0].tools).toEqual(tools);
  });

  it("returns tool calls, streamed and not", async () => {
    const toolCalls = [{ function: { name: "w", arguments: '{"city":"Paris"}' } }];
    groq = new FakeProvider("groq", { [BIG]: { content: "", toolCalls } });
    providerRegistry.override([groq]);
    const body = { model: `groq/${BIG}`, messages, tools: [{ type: "function", function: { name: "w" } }] };
    const plain = await (await chat(post(body))).json();
    expect(plain.choices[0]).toMatchObject({ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ type: "function" }] } });
    expect(plain.choices[0].message.tool_calls[0].id).toBeTruthy();
    const chunks = await frames(await chat(post({ ...body, stream: true })));
    const call = chunks.flatMap((chunk) => chunk.choices[0]?.delta?.tool_calls ?? [])[0];
    expect(call).toMatchObject({ index: 0, type: "function", function: { name: "w" } });
  });

  it("uses OpenAI's error format", async () => {
    const response = await chat(post({ messages: [] }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ type: "invalid_request_error", code: "invalid_request" });
    const paid = await chat(post({ model: "gemini/gemini-4-carbon", messages }));
    expect(paid.status).toBe(404);
  });

  it("replays idempotent requests and rejects reuse", async () => {
    const body = { model: `groq/${BIG}`, messages, idempotency_key: "abcdefgh-1" };
    const first = await (await chat(post(body))).json();
    const again = await chat(post(body));
    expect(again.headers.get("idempotent-replay")).toBe("true");
    expect(await again.json()).toEqual(first);
    expect(groq.calls).toHaveLength(1);
    expect((await chat(post({ ...body, messages: [{ role: "user", content: "other" }] }))).status).toBe(422);
  });

  it("lists models", async () => {
    const { data } = await (await listModels(get())).json();
    expect(data.map((model: { id: string }) => model.id)).toEqual(expect.arrayContaining(["auto", `groq/${BIG}`]));
  });
});

describe("native endpoint", () => {
  it("returns the answer with a receipt", async () => {
    const body = await (await native(post({ prompt: "hello" }))).json();
    expect(body.content).toBe("one two");
    expect(body.routingDecision).toMatchObject({ provider: "groq", estimatedCostUsd: 0, verification: { status: "unchecked" } });
  });

  it("streams named events", async () => {
    const text = await (await native(post({ prompt: "hello", stream: true }))).text();
    expect(text.match(/^event: \w+/gm)).toEqual(["event: routing_decision", "event: content", "event: content", "event: done"]);
  });

  it("hides provider details in errors", async () => {
    const down = failure("groq", "unavailable");
    providerRegistry.override([new FakeProvider("groq", { [BIG]: down, "qwen/qwen3.8-27b": down, "openai/gpt-oss-20b": down })]);
    const response = await native(post({ prompt: "hello" }));
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("all_models_failed");
  });
});

describe("access", () => {
  it("local mode rejects other websites and other hosts", async () => {
    expect((await native(post({ prompt: "x" }, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await native(post({ prompt: "x" }, { host: "evil.example" }))).status).toBe(403);
    expect((await native(post({ prompt: "x" }, { origin: "http://localhost:3000" }))).status).toBe(200);
  });

  it("never asks for a password on your own computer", async () => {
    vi.stubEnv("MODELROUTE_DASHBOARD_API_KEY", "for hosting");
    const own = { "x-forwarded-for": "::ffff:127.0.0.1", "x-forwarded-host": "localhost:3000" };
    expect((await listKeys(get("", own))).status).toBe(200);
    expect(await (await readSession(get("", own))).json()).toEqual({ authenticated: true, local: true, problem: null });
    // The same server reached through a tunnel, a proxy or the network.
    const elsewhere: Record<string, string>[] = [
      { host: "me.tunnel.example" },
      { "x-forwarded-for": "203.0.113.9" },
      { "x-forwarded-for": "203.0.113.9, 127.0.0.1" },
      { "x-forwarded-host": "me.tunnel.example" },
      { forwarded: "for=203.0.113.9" },
    ];
    for (const headers of elsewhere) {
      expect((await listKeys(get("", headers))).status).toBe(401);
    }
  });

  it("keeps a device in use signed in", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MODELROUTE_DASHBOARD_API_KEY", "pw");
    const cookieFrom = (daysAgo: number) => ({ cookie: `modelroute_session=${createSession(Date.now() - daysAgo * 86_400_000)}` });
    expect((await readSession(get("", cookieFrom(0)))).headers.get("set-cookie")).toBeNull();
    expect((await readSession(get("", cookieFrom(5)))).headers.get("set-cookie")).toMatch(/modelroute_session=\d+/);
    expect((await readSession(get("", cookieFrom(91)))).headers.get("set-cookie")).toBeNull();
  });

  it("a production server without a password stays locked", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect((await listKeys(get())).status).toBe(503);
    expect((await (await readSession(get())).json()).problem).toMatch(/MODELROUTE_DASHBOARD_API_KEY/);
  });

  it("signs in, creates a key, uses it, and revokes it", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MODELROUTE_DASHBOARD_API_KEY", "correct horse");
    expect((await listKeys(get())).status).toBe(401);
    expect((await login(post({ key: "wrong" }))).status).toBe(401);
    const signedIn = await login(post({ key: "correct horse" }));
    const cookie = signedIn.headers.get("set-cookie")!.split(";")[0];
    expect(cookie).not.toContain("correct");

    const created = await (await createKey(post({ name: "app", rateLimitRpm: 2 }, { cookie }))).json();
    const bearer = { authorization: `Bearer ${created.rawKey}` };
    expect((await native(post({ prompt: "x" }))).status).toBe(401);
    expect((await native(post({ prompt: "x" }, bearer))).status).toBe(200);
    // Keys call models; they cannot manage the account.
    expect((await listKeys(get("", bearer))).status).toBe(401);
    expect((await native(post({ prompt: "x" }, bearer))).status).toBe(200);
    const limited = await native(post({ prompt: "x" }, bearer));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();

    const listed = await (await listKeys(get("", { cookie }))).json();
    expect(JSON.stringify(listed)).not.toContain(created.rawKey);
    expect(listed.keys[0].keyHash).toBeUndefined();
    await revokeKey(get(`?id=${created.key.id}`, { cookie }));
    expect((await native(post({ prompt: "x" }, bearer))).status).toBe(401);
  });

  it("rejects forged and expired sessions and slows guessing", async () => {
    vi.stubEnv("MODELROUTE_DASHBOARD_API_KEY", "pw");
    const token = createSession();
    expect(isSessionValid(token)).toBe(true);
    expect(isSessionValid(token.replace(/^\d/, "9"))).toBe(false);
    expect(isSessionValid(token, Date.now() + 91 * 86_400_000)).toBe(false);
    expect(isSessionValid("pw")).toBe(false);
    const statuses = [];
    for (let i = 0; i < 9; i++) statuses.push((await login(post({ key: "guess" }))).status);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe("dashboard endpoints", () => {
  it("saves policies, refuses paid models, and applies them", async () => {
    const policy = { taskType: "simple_qa", priority: "quality", candidates: [{ provider: "groq", model: "openai/gpt-oss-20b", weight: 5 }] };
    expect((await savePolicy(post(policy))).status).toBe(200);
    expect((await savePolicy(post({ ...policy, candidates: [{ provider: "groq", model: "paid", weight: 1 }] }))).status).toBe(400);
    expect((await (await getPolicies(get())).json()).policies).toHaveLength(1);
    const { decision } = await (await simulate(post({ prompt: "What is the capital of France?" }))).json();
    expect(decision).toMatchObject({ mode: "policy", taskType: "simple_qa" });
    expect(groq.calls).toHaveLength(0);
  });

  it("reports models, stats, history and Night Shift", async () => {
    const { routingDecision } = await (await native(post({ prompt: "hello" }))).json();
    const overview = await (await models(get())).json();
    expect(overview.providers).toHaveLength(6);
    expect(overview.providers.find((item: { name: string }) => item.name === "groq").models.reduce((sum: number, model: { quota: { usedToday: number } }) => sum + model.quota.usedToday, 0)).toBe(1);
    expect(await (await stats(get("?period=24h"))).json()).toMatchObject({ requests: 1, answered: 1, tokens: 15 });
    expect((await (await history(get("?provider=groq"))).json()).requests).toHaveLength(1);
    expect((await feedback(post({ id: routingDecision.id, good: true }))).status).toBe(200);
    expect((await store.listEvidence())[0]).toMatchObject({ source: "feedback", passes: 1 });
    expect((await (await nightshiftAction(post({ action: "enable" }))).json()).enabled).toBe(true);
    expect((await (await nightshift(get())).json()).matrix.length).toBeGreaterThan(0);
  });

  it("protects the cron endpoint", async () => {
    expect((await cron(get())).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "s");
    expect((await cron(get("", { authorization: "Bearer s" }))).status).toBe(200);
  });
});
