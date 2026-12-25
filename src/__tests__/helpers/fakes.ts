import { openSqlite, toNumberedParams, type Db } from "@/lib/store/db";
import { migrate } from "@/lib/store/schema";
import { Store } from "@/lib/store/store";
import { setStore } from "@/lib/store";
import { circuitBreaker } from "@/lib/core/circuit-breaker";
import { providerRegistry } from "@/lib/providers/registry";
import {
  PROVIDER_NAMES,
  ProviderError,
  type CompletionRequest,
  type CompletionResponse,
  type LLMProvider,
  type ProviderName,
  type StreamChunk,
} from "@/lib/core/types";

export async function sqliteStore(): Promise<Store> {
  const db = openSqlite(":memory:");
  await migrate(db);
  return new Store(db);
}

/** Real Postgres compiled to WebAssembly. */
export async function postgresDb(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = await PGlite.create();
  return {
    kind: "postgres",
    async query<T>(sql: string, params: (string | number | null)[] = []) {
      return (await pg.query(toNumberedParams(sql), params)).rows as T[];
    },
    async exec(sql) {
      await pg.exec(sql);
    },
    close: () => pg.close(),
  };
}

type Reply =
  | string
  | ProviderError
  | Partial<CompletionResponse>
  | ((request: CompletionRequest) => string | Partial<CompletionResponse>);

/** A provider whose replies are scripted per model. */
export class FakeProvider implements LLMProvider {
  calls: CompletionRequest[] = [];
  constructor(
    readonly name: ProviderName,
    private readonly replies: Record<string, Reply | Reply[]>,
  ) {}

  private next(request: CompletionRequest): Partial<CompletionResponse> {
    this.calls.push(request);
    const entry = this.replies[request.model] ?? "ok";
    let reply = Array.isArray(entry)
      ? entry.length > 1
        ? entry.shift()!
        : entry[0]
      : entry;
    if (reply instanceof ProviderError) throw reply;
    if (typeof reply === "function") reply = reply(request);
    return typeof reply === "string" ? { content: reply } : (reply as Partial<CompletionResponse>);
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const reply = this.next(request);
    return {
      content: "",
      finishReason: reply.toolCalls ? "tool_calls" : "stop",
      model: request.model,
      provider: this.name,
      inputTokens: 10,
      outputTokens: 5,
      latencyMs: 20,
      ...reply,
    };
  }

  async *stream(request: CompletionRequest): AsyncGenerator<StreamChunk> {
    const reply = this.next(request);
    for (const word of (reply.content ?? "").match(/\S+\s*|\s+/g) ?? []) {
      if (request.signal?.aborted) {
        throw new ProviderError("Cancelled", this.name, "cancelled");
      }
      yield { content: word };
    }
    if (reply.toolCalls) yield { toolCalls: reply.toolCalls };
    yield { finishReason: reply.finishReason ?? (reply.toolCalls ? "tool_calls" : "stop") };
    yield { usage: { inputTokens: 10, outputTokens: 5 } };
  }

  async listModels() {
    return null;
  }
}

export const failure = (
  provider: ProviderName,
  kind: ProviderError["kind"],
  extra: { retryAfterMs?: number; dailyLimit?: number } = {},
) => new ProviderError(kind, provider, kind, undefined, extra.retryAfterMs, extra.dailyLimit);

/** Fresh database, healthy providers. Returns the store. */
export async function setup(providers: LLMProvider[]): Promise<Store> {
  const store = await sqliteStore();
  setStore(store);
  providerRegistry.override(providers);
  for (const name of PROVIDER_NAMES) circuitBreaker.reset(name);
  return store;
}
