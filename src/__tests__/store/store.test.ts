import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/lib/store/schema";
import { CANCELLED_MESSAGE, Store, usageKey, type RequestRecord } from "@/lib/store/store";
import { openSqlite, type Db } from "@/lib/store/db";
import { postgresDb } from "../helpers/fakes";

const record = (id: string, extra: Partial<RequestRecord> = {}): RequestRecord => ({
  id,
  createdAt: 1000,
  keyId: null,
  taskType: "general",
  classifier: "rules",
  provider: "groq",
  model: "openai/gpt-oss-20b",
  priority: "quality",
  reason: "because",
  status: "success",
  verification: { status: "passed", checks: [] },
  latencyMs: 12.7,
  inputTokens: 1,
  outputTokens: 2,
  promptHash: "h",
  promptLength: 3,
  promptText: null,
  responseText: null,
  trace: [{ a: 1 }],
  error: null,
  feedback: null,
  ...extra,
});

describe.each<[string, () => Promise<Db>]>([
  ["sqlite", async () => openSqlite(":memory:")],
  ["postgres", postgresDb],
])("Store on %s", (_name, open) => {
  let db: Db;
  let store: Store;
  beforeAll(async () => {
    db = await open();
    await migrate(db);
    await migrate(db);
    store = new Store(db);
  }, 30_000);
  afterAll(() => db.close());

  it("stores, filters and pages requests", async () => {
    await store.logRequest(record("r1"));
    await store.logRequest(record("r2", { createdAt: 2000, provider: "ovh", model: "50%_off", status: "error" }));
    expect((await store.listRequests()).map((row) => row.id)).toEqual(["r2", "r1"]);
    expect(await store.getRequest("r1")).toEqual({ ...record("r1"), latencyMs: 13 });
    expect((await store.listRequests({ before: 2000 })).map((row) => row.id)).toEqual(["r1"]);
    expect(await store.listRequests({ provider: "ovh", status: "error" })).toHaveLength(1);
    expect(await store.listRequests({ search: "50%_" })).toHaveLength(1);
    expect(await store.listRequests({ search: "GPT-OSS" })).toHaveLength(1);
    expect(await store.listRequests({ search: "%" })).toHaveLength(1);
    await store.logRequest(record("r-stopped", { createdAt: 2500, status: "error", error: CANCELLED_MESSAGE }));
    expect(await store.statRows(1500)).toHaveLength(1);
    expect((await store.statRows(1500))[0]).toMatchObject({ provider: "ovh", tokens: 3 });
  });

  it("accepts feedback once", async () => {
    expect(await store.setFeedback("r1", true)).toBe(true);
    expect(await store.setFeedback("r1", false)).toBe(false);
  });

  it("adds usage atomically", async () => {
    const add = () => store.addUsage([{ bucket: "model:x|day", windowStart: 86_400_000, requests: 1, tokens: 5, units: 0.5 }]);
    await Promise.all([add(), add(), add()]);
    const totals = (await add()).get(usageKey("model:x|day", 86_400_000));
    expect(totals).toEqual({ requests: 4, tokens: 20, units: 2 });
    expect((await store.getUsage(0)).size).toBe(1);
    expect((await store.getUsage(86_400_001)).size).toBe(0);
  });

  it("keeps blocks and observed limits separate", async () => {
    await store.blockModel("groq/a", 5000, "busy");
    await store.observeQuota("groq/a", 100, 40);
    expect((await store.listModelStates()).get("groq/a")).toMatchObject({ blockedUntil: 5000, dailyLimit: 100, remaining: 40 });
    await store.clearBlocks("groq");
    expect((await store.listModelStates()).get("groq/a")).toMatchObject({ blockedUntil: null, dailyLimit: 100 });
  });

  it("totals evidence", async () => {
    const entry = { taskType: "general" as const, provider: "groq" as const, model: "m", source: "check" as const, latencyMs: 10 };
    await store.addEvidence({ ...entry, passed: true });
    await store.addEvidence({ ...entry, passed: false });
    expect(await store.listEvidence()).toEqual([{ taskType: "general", provider: "groq", model: "m", source: "check", trials: 2, passes: 1, latencyTotal: 20 }]);
  });

  it("caps samples and forgets their trials", async () => {
    for (let i = 0; i < 4; i++) {
      await store.addSample({ id: `s${i}`, createdAt: Date.now() + i, taskType: "general", messages: [{ role: "user", content: "x" }], verify: { mode: "auto" } }, 2);
    }
    expect((await store.listSamples()).map((item) => item.id)).toEqual(["s3", "s2"]);
    await store.addTrial("s0", "groq", "m");
    await store.addTrial("s3", "groq", "m");
    await store.purge();
    expect([...(await store.listTrials())]).toEqual(["s3|groq/m"]);
  });

  it("manages keys, policies, runs and settings", async () => {
    const key = { id: "k", name: "n", keyHash: "hash", keyPrefix: "p", rateLimitRpm: 5, revoked: false, lastUsedAt: null, createdAt: 1 };
    await store.createKey(key);
    expect(await store.findKey("hash")).toEqual(key);
    expect(await store.revokeKey("k")).toBe(true);
    expect(await store.revokeKey("missing")).toBe(false);
    expect((await store.listKeys())[0].revoked).toBe(true);
    const policy = { taskType: "general" as const, priority: "fast" as const, candidates: [{ provider: "groq" as const, model: "m", weight: 1 }] };
    await store.savePolicy(policy);
    await store.savePolicy(policy);
    expect(await store.listPolicies()).toEqual([policy]);
    await store.deletePolicy("general", "fast");
    expect(await store.listPolicies()).toEqual([]);
    await store.saveRun({ id: "run", startedAt: 1, finishedAt: 2, trigger: "manual", summary: { calls: 1 } });
    expect((await store.listRuns())[0].summary).toEqual({ calls: 1 });
  });

  it("lets only one holder take a lock until it expires", async () => {
    expect(await store.takeLock("job", 50)).toBe(true);
    expect(await store.takeLock("job", 50)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(await store.takeLock("job", 1000)).toBe(true);
    await store.releaseLock("job");
    expect(await store.takeLock("job", 1000)).toBe(true);
  });

  it("claims idempotency keys once", async () => {
    expect(await store.claimIdempotency("i", "h")).toEqual({ state: "new" });
    expect(await store.claimIdempotency("i", "h")).toEqual({ state: "pending" });
    expect(await store.claimIdempotency("i", "other")).toEqual({ state: "mismatch" });
    await store.finishIdempotency("i", "{}");
    expect(await store.claimIdempotency("i", "h")).toEqual({ state: "done", response: "{}" });
    // A claim left behind by a crash can be taken over; a finished one cannot.
    expect(await store.claimIdempotency("crashed", "h")).toEqual({ state: "new" });
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3 * 60_000);
    expect(await store.claimIdempotency("crashed", "h")).toEqual({ state: "new" });
    expect(await store.claimIdempotency("crashed", "h")).toEqual({ state: "pending" });
    expect((await store.claimIdempotency("i", "h")).state).toBe("done");
    later.mockRestore();
  });
});

describe("Postgres import from earlier versions", () => {
  it("copies keys and history once and keeps tables private", async () => {
    const db = await postgresDb();
    await db.exec(`
      CREATE TABLE public.api_keys (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), key_hash TEXT, key_prefix TEXT, name TEXT,
        rate_limit_rpm INTEGER, is_revoked BOOLEAN, last_used_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW());
      INSERT INTO public.api_keys (key_hash, key_prefix, name, rate_limit_rpm, is_revoked) VALUES ('h1','p','old',60,true);
      CREATE TABLE public.request_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), created_at TIMESTAMPTZ DEFAULT NOW(), task_type TEXT,
        classifier_mode TEXT, provider TEXT, model TEXT, priority TEXT, routing_reason TEXT, status TEXT, latency_ms INTEGER,
        input_tokens INTEGER, output_tokens INTEGER, prompt_hash TEXT, prompt_length INTEGER, prompt_text TEXT, response_text TEXT, error_message TEXT);
      INSERT INTO public.request_logs (task_type, classifier_mode, provider, model, priority, routing_reason, status, latency_ms, input_tokens, output_tokens, prompt_hash, prompt_length)
        VALUES ('general','rules','groq','m','quality','r','success',5,1,1,'h',1);`);
    await migrate(db);
    await migrate(db);
    const store = new Store(db);
    expect(await store.listKeys()).toMatchObject([{ name: "old", revoked: true }]);
    expect(await store.listRequests()).toHaveLength(1);
    const open = await db.query("SELECT relname FROM pg_class WHERE relname LIKE 'mr\\_%' AND relkind = 'r' AND NOT relrowsecurity");
    expect(open).toEqual([]);
    await db.close();
  }, 30_000);
});
