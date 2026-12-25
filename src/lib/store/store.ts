/** All persistence. Works the same on SQLite and Postgres. */

import type {
  Policy,
  PriorityMode,
  ProviderName,
  RoutingCandidate,
  TaskType,
  Verification,
  VerifySpec,
  Message,
} from "@/lib/core/types";
import type { Db, Param, Row } from "./db";

/** The error stored for a request its caller stopped. */
export const CANCELLED_MESSAGE = "The request was cancelled.";

export interface RequestRecord {
  id: string;
  createdAt: number;
  keyId: string | null;
  taskType: string;
  classifier: string;
  provider: string;
  model: string;
  priority: string;
  reason: string;
  status: "success" | "fallback" | "error";
  verification: Verification;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  promptHash: string;
  promptLength: number;
  promptText: string | null;
  responseText: string | null;
  trace: unknown;
  error: string | null;
  feedback: number | null;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  keyHash: string;
  keyPrefix: string;
  rateLimitRpm: number;
  revoked: boolean;
  lastUsedAt: number | null;
  createdAt: number;
}

export interface UsageEntry {
  bucket: string;
  windowStart: number;
  requests?: number;
  tokens?: number;
  units?: number;
}

export interface UsageTotals {
  requests: number;
  tokens: number;
  units: number;
}

export interface ModelState {
  modelKey: string;
  blockedUntil: number | null;
  blockReason: string | null;
  dailyLimit: number | null;
  remaining: number | null;
  observedAt: number | null;
}

export type EvidenceSource = "check" | "feedback" | "judge";

export interface EvidenceRow {
  taskType: TaskType;
  provider: ProviderName;
  model: string;
  source: EvidenceSource;
  trials: number;
  passes: number;
  latencyTotal: number;
}

export interface Sample {
  id: string;
  createdAt: number;
  taskType: TaskType;
  messages: Message[];
  verify: VerifySpec;
}

export interface RunRecord {
  id: string;
  startedAt: number;
  finishedAt: number | null;
  trigger: string;
  summary: unknown;
}

export interface RequestFilter {
  limit?: number;
  before?: number;
  provider?: string;
  taskType?: string;
  status?: string;
  search?: string;
}

const DAY_MS = 86_400_000;
/** Longer than any request may run. */
const ABANDONED_CLAIM_MS = 2 * 60_000;
export const usageKey = (bucket: string, windowStart: number) =>
  `${bucket}@${windowStart}`;
export const dayKey = (time = Date.now()) =>
  new Date(time).toISOString().slice(0, 10);

const num = (value: unknown) => Number(value ?? 0);
const numOrNull = (value: unknown) =>
  value === null || value === undefined ? null : Number(value);
const textOrNull = (value: unknown) =>
  value === null || value === undefined ? null : String(value);

function parseJson<T>(value: unknown, fallback: T): T {
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return fallback;
  }
}

export class Store {
  constructor(readonly db: Db) {}

  // ─── Requests ──────────────────────────────────────────────

  async logRequest(record: RequestRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO mr_requests (id, created_at, key_id, task_type, classifier,
        provider, model, priority, reason, status, verification, latency_ms,
        input_tokens, output_tokens, prompt_hash, prompt_length, prompt_text,
        response_text, trace, error, feedback)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        record.id,
        record.createdAt,
        record.keyId,
        record.taskType,
        record.classifier,
        record.provider,
        record.model,
        record.priority,
        record.reason,
        record.status,
        JSON.stringify(record.verification),
        Math.round(record.latencyMs),
        Math.round(record.inputTokens),
        Math.round(record.outputTokens),
        record.promptHash,
        record.promptLength,
        record.promptText,
        record.responseText,
        JSON.stringify(record.trace),
        record.error,
        record.feedback,
      ],
    );
  }

  async listRequests(filter: RequestFilter = {}): Promise<RequestRecord[]> {
    const where: string[] = [];
    const params: Param[] = [];
    const add = (sql: string, value: Param) => {
      where.push(sql);
      params.push(value);
    };
    if (filter.before) add("created_at < ?", filter.before);
    if (filter.provider) add("provider = ?", filter.provider);
    if (filter.taskType) add("task_type = ?", filter.taskType);
    if (filter.status) add("status = ?", filter.status);
    if (filter.search) {
      const term = `%${filter.search.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
      where.push(
        "(LOWER(model) LIKE ? ESCAPE '\\' OR LOWER(id) LIKE ? ESCAPE '\\')",
      );
      params.push(term, term);
    }
    const rows = await this.db.query<Row>(
      `SELECT * FROM mr_requests ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY created_at DESC LIMIT ?`,
      [...params, Math.min(filter.limit ?? 50, 500)],
    );
    return rows.map(toRequest);
  }

  async getRequest(id: string): Promise<RequestRecord | null> {
    const rows = await this.db.query<Row>(
      "SELECT * FROM mr_requests WHERE id = ?",
      [id],
    );
    return rows[0] ? toRequest(rows[0]) : null;
  }

  /** Returns false when this request already had feedback. */
  async setFeedback(id: string, good: boolean): Promise<boolean> {
    const rows = await this.db.query(
      "UPDATE mr_requests SET feedback = ? WHERE id = ? AND feedback IS NULL RETURNING id",
      [good ? 1 : 0, id],
    );
    return rows.length > 0;
  }

  /** Requests the caller stopped are neither answers nor failures, so they are left out. */
  async statRows(since: number) {
    const rows = await this.db.query<Row>(
      `SELECT created_at, provider, model, task_type, status, latency_ms,
        input_tokens, output_tokens, verification
       FROM mr_requests WHERE created_at >= ? AND (error IS NULL OR error <> ?)
       ORDER BY created_at DESC LIMIT 20000`,
      [since, CANCELLED_MESSAGE],
    );
    return rows.map((row) => ({
      createdAt: num(row.created_at),
      provider: String(row.provider),
      model: String(row.model),
      taskType: String(row.task_type),
      status: String(row.status),
      latencyMs: num(row.latency_ms),
      tokens: num(row.input_tokens) + num(row.output_tokens),
      verification: parseJson<Verification>(row.verification, {
        status: "unchecked",
        checks: [],
      }).status,
    }));
  }

  // ─── API keys ──────────────────────────────────────────────

  async createKey(key: ApiKeyRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO mr_api_keys (id, name, key_hash, key_prefix, rate_limit_rpm,
        revoked, last_used_at, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      [
        key.id,
        key.name,
        key.keyHash,
        key.keyPrefix,
        key.rateLimitRpm,
        key.revoked ? 1 : 0,
        key.lastUsedAt,
        key.createdAt,
      ],
    );
  }

  async listKeys(): Promise<ApiKeyRecord[]> {
    const rows = await this.db.query<Row>(
      "SELECT * FROM mr_api_keys ORDER BY created_at DESC",
    );
    return rows.map(toKey);
  }

  async findKey(keyHash: string): Promise<ApiKeyRecord | null> {
    const rows = await this.db.query<Row>(
      "SELECT * FROM mr_api_keys WHERE key_hash = ?",
      [keyHash],
    );
    return rows[0] ? toKey(rows[0]) : null;
  }

  async revokeKey(id: string): Promise<boolean> {
    const rows = await this.db.query(
      "UPDATE mr_api_keys SET revoked = 1 WHERE id = ? RETURNING id",
      [id],
    );
    return rows.length > 0;
  }

  async touchKey(id: string): Promise<void> {
    await this.db.query("UPDATE mr_api_keys SET last_used_at = ? WHERE id = ?", [
      Date.now(),
      id,
    ]);
  }

  // ─── Policies ──────────────────────────────────────────────

  async listPolicies(): Promise<Policy[]> {
    const rows = await this.db.query<Row>("SELECT * FROM mr_policies");
    return rows.map((row) => ({
      taskType: String(row.task_type) as TaskType,
      priority: String(row.priority) as PriorityMode,
      candidates: parseJson<RoutingCandidate[]>(row.candidates, []),
    }));
  }

  async savePolicy(policy: Policy): Promise<void> {
    await this.db.query(
      `INSERT INTO mr_policies (task_type, priority, candidates, updated_at)
       VALUES (?,?,?,?)
       ON CONFLICT (task_type, priority) DO UPDATE SET
        candidates = excluded.candidates, updated_at = excluded.updated_at`,
      [
        policy.taskType,
        policy.priority,
        JSON.stringify(policy.candidates),
        Date.now(),
      ],
    );
  }

  async deletePolicy(taskType: string, priority: string): Promise<void> {
    await this.db.query(
      "DELETE FROM mr_policies WHERE task_type = ? AND priority = ?",
      [taskType, priority],
    );
  }

  // ─── Usage counters ────────────────────────────────────────

  /** Atomically add to counters and return the new totals. */
  async addUsage(entries: UsageEntry[]): Promise<Map<string, UsageTotals>> {
    const totals = new Map<string, UsageTotals>();
    if (!entries.length) return totals;
    const params: Param[] = entries.flatMap((entry) => [
      entry.bucket,
      entry.windowStart,
      Math.round(entry.requests ?? 0),
      Math.round(entry.tokens ?? 0),
      entry.units ?? 0,
    ]);
    const rows = await this.db.query<Row>(
      `INSERT INTO mr_usage (bucket, window_start, requests, tokens, units)
       VALUES ${entries.map(() => "(?,?,?,?,?)").join(",")}
       ON CONFLICT (bucket, window_start) DO UPDATE SET
        requests = mr_usage.requests + excluded.requests,
        tokens = mr_usage.tokens + excluded.tokens,
        units = mr_usage.units + excluded.units
       RETURNING bucket, window_start, requests, tokens, units`,
      params,
    );
    for (const row of rows) totals.set(...toUsage(row));
    return totals;
  }

  async getUsage(since: number): Promise<Map<string, UsageTotals>> {
    const rows = await this.db.query<Row>(
      `SELECT bucket, window_start, requests, tokens, units FROM mr_usage
       WHERE window_start >= ? AND bucket LIKE 'model:%'`,
      [since],
    );
    return new Map(rows.map(toUsage));
  }

  // ─── Model state ───────────────────────────────────────────

  async listModelStates(): Promise<Map<string, ModelState>> {
    const rows = await this.db.query<Row>("SELECT * FROM mr_model_state");
    return new Map(
      rows.map((row) => [
        String(row.model_key),
        {
          modelKey: String(row.model_key),
          blockedUntil: numOrNull(row.blocked_until),
          blockReason: textOrNull(row.block_reason),
          dailyLimit: numOrNull(row.daily_limit),
          remaining: numOrNull(row.remaining),
          observedAt: numOrNull(row.observed_at),
        },
      ]),
    );
  }

  async blockModel(key: string, until: number, reason: string): Promise<void> {
    await this.db.query(
      `INSERT INTO mr_model_state (model_key, blocked_until, block_reason)
       VALUES (?,?,?)
       ON CONFLICT (model_key) DO UPDATE SET
        blocked_until = excluded.blocked_until, block_reason = excluded.block_reason`,
      [key, Math.round(until), reason.slice(0, 300)],
    );
  }

  /** Lift blocks for one provider, for example after its key changed. */
  async clearBlocks(provider: string): Promise<void> {
    await this.db.query(
      "UPDATE mr_model_state SET blocked_until = NULL, block_reason = NULL WHERE model_key LIKE ?",
      [`${provider}/%`],
    );
  }

  async observeQuota(
    key: string,
    dailyLimit: number,
    remaining: number | null,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO mr_model_state (model_key, daily_limit, remaining, observed_at)
       VALUES (?,?,?,?)
       ON CONFLICT (model_key) DO UPDATE SET daily_limit = excluded.daily_limit,
        remaining = excluded.remaining, observed_at = excluded.observed_at`,
      [key, dailyLimit, remaining, Date.now()],
    );
  }

  // ─── Evidence ──────────────────────────────────────────────

  async addEvidence(entry: {
    taskType: TaskType;
    provider: ProviderName;
    model: string;
    source: EvidenceSource;
    passed: boolean;
    latencyMs: number;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO mr_evidence (day, task_type, provider, model, source, trials,
        passes, latency_total) VALUES (?,?,?,?,?,1,?,?)
       ON CONFLICT (day, task_type, provider, model, source) DO UPDATE SET
        trials = mr_evidence.trials + 1,
        passes = mr_evidence.passes + excluded.passes,
        latency_total = mr_evidence.latency_total + excluded.latency_total`,
      [
        dayKey(),
        entry.taskType,
        entry.provider,
        entry.model,
        entry.source,
        entry.passed ? 1 : 0,
        Math.round(entry.latencyMs),
      ],
    );
  }

  async listEvidence(days = 30): Promise<EvidenceRow[]> {
    const rows = await this.db.query<Row>(
      `SELECT task_type, provider, model, source, SUM(trials) AS trials,
        SUM(passes) AS passes, SUM(latency_total) AS latency_total
       FROM mr_evidence WHERE day >= ?
       GROUP BY task_type, provider, model, source`,
      [dayKey(Date.now() - days * DAY_MS)],
    );
    return rows.map((row) => ({
      taskType: String(row.task_type) as TaskType,
      provider: String(row.provider) as ProviderName,
      model: String(row.model),
      source: String(row.source) as EvidenceSource,
      trials: num(row.trials),
      passes: num(row.passes),
      latencyTotal: num(row.latency_total),
    }));
  }

  async clearEvidence(): Promise<void> {
    await this.db.query("DELETE FROM mr_evidence");
    await this.db.query("DELETE FROM mr_trials");
  }

  // ─── Night Shift ───────────────────────────────────────────

  async addSample(sample: Sample, keep: number): Promise<void> {
    await this.db.query(
      `INSERT INTO mr_samples (id, created_at, task_type, messages, verify)
       VALUES (?,?,?,?,?) ON CONFLICT (id) DO NOTHING`,
      [
        sample.id,
        sample.createdAt,
        sample.taskType,
        JSON.stringify(sample.messages),
        JSON.stringify(sample.verify),
      ],
    );
    await this.db.query(
      `DELETE FROM mr_samples WHERE id NOT IN
        (SELECT id FROM mr_samples ORDER BY created_at DESC, id LIMIT ?)`,
      [keep],
    );
  }

  async countSamples(): Promise<number> {
    const [row] = await this.db.query<Row>("SELECT COUNT(*) AS total FROM mr_samples");
    return num(row?.total);
  }

  async listSamples(limit = 200): Promise<Sample[]> {
    const rows = await this.db.query<Row>(
      "SELECT * FROM mr_samples ORDER BY created_at DESC LIMIT ?",
      [limit],
    );
    return rows.map((row) => ({
      id: String(row.id),
      createdAt: num(row.created_at),
      taskType: String(row.task_type) as TaskType,
      messages: parseJson<Message[]>(row.messages, []),
      verify: parseJson<VerifySpec>(row.verify, { mode: "auto" }),
    }));
  }

  async deleteSamples(): Promise<void> {
    await this.db.query("DELETE FROM mr_samples");
    await this.db.query("DELETE FROM mr_trials");
  }

  async addTrial(sampleId: string, provider: string, model: string) {
    await this.db.query(
      `INSERT INTO mr_trials (sample_id, provider, model, created_at)
       VALUES (?,?,?,?) ON CONFLICT (sample_id, provider, model) DO NOTHING`,
      [sampleId, provider, model, Date.now()],
    );
  }

  async listTrials(): Promise<Set<string>> {
    const rows = await this.db.query<Row>(
      "SELECT sample_id, provider, model FROM mr_trials",
    );
    return new Set(
      rows.map((row) => `${row.sample_id}|${row.provider}/${row.model}`),
    );
  }

  async saveRun(run: RunRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO mr_runs (id, started_at, finished_at, trigger_name, summary)
       VALUES (?,?,?,?,?)
       ON CONFLICT (id) DO UPDATE SET finished_at = excluded.finished_at,
        summary = excluded.summary`,
      [
        run.id,
        run.startedAt,
        run.finishedAt,
        run.trigger,
        JSON.stringify(run.summary),
      ],
    );
  }

  async listRuns(limit = 14): Promise<RunRecord[]> {
    const rows = await this.db.query<Row>(
      "SELECT * FROM mr_runs ORDER BY started_at DESC LIMIT ?",
      [limit],
    );
    return rows.map((row) => ({
      id: String(row.id),
      startedAt: num(row.started_at),
      finishedAt: numOrNull(row.finished_at),
      trigger: String(row.trigger_name),
      summary: parseJson<unknown>(row.summary, {}),
    }));
  }

  // ─── Settings, locks, idempotency ──────────────────────────

  async getSetting(name: string): Promise<string | null> {
    const rows = await this.db.query<Row>(
      "SELECT value FROM mr_settings WHERE name = ?",
      [name],
    );
    return rows[0] ? String(rows[0].value) : null;
  }

  async setSetting(name: string, value: string): Promise<void> {
    await this.db.query(
      `INSERT INTO mr_settings (name, value) VALUES (?,?)
       ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
      [name, value],
    );
  }

  /** Take a named lock that expires on its own if the holder dies. */
  async takeLock(name: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const rows = await this.db.query(
      `INSERT INTO mr_settings (name, value) VALUES (?,?)
       ON CONFLICT (name) DO UPDATE SET value = excluded.value
        WHERE CAST(mr_settings.value AS BIGINT) < ?
       RETURNING name`,
      [`lock:${name}`, String(now + ttlMs), now],
    );
    return rows.length > 0;
  }

  async releaseLock(name: string): Promise<void> {
    await this.db.query("DELETE FROM mr_settings WHERE name = ?", [`lock:${name}`]);
  }

  /** Claim an idempotency key, or report what happened to the first request. */
  async claimIdempotency(
    id: string,
    requestHash: string,
  ): Promise<
    | { state: "new" }
    | { state: "pending" | "mismatch" }
    | { state: "done"; response: string }
  > {
    const now = Date.now();
    // An unfinished claim this old belongs to a process that died, and a
    // finished one is only replayed for a day.
    const claimed = await this.db.query(
      `INSERT INTO mr_idempotency (id, request_hash, created_at) VALUES (?,?,?)
       ON CONFLICT (id) DO UPDATE
         SET request_hash = excluded.request_hash, created_at = excluded.created_at, response = NULL
         WHERE (mr_idempotency.response IS NULL AND mr_idempotency.created_at < ?)
            OR mr_idempotency.created_at < ?
       RETURNING id`,
      [id, requestHash, now, now - ABANDONED_CLAIM_MS, now - DAY_MS],
    );
    if (claimed.length) return { state: "new" };
    const [row] = await this.db.query<Row>(
      "SELECT request_hash, response FROM mr_idempotency WHERE id = ?",
      [id],
    );
    if (!row) return { state: "pending" };
    if (row.request_hash !== requestHash) return { state: "mismatch" };
    return row.response === null || row.response === undefined
      ? { state: "pending" }
      : { state: "done", response: String(row.response) };
  }

  async finishIdempotency(id: string, response: string | null): Promise<void> {
    if (response === null) {
      await this.db.query("DELETE FROM mr_idempotency WHERE id = ?", [id]);
    } else {
      await this.db.query("UPDATE mr_idempotency SET response = ? WHERE id = ?", [
        response,
        id,
      ]);
    }
  }

  /** Drop data that is past its useful life. */
  async purge(): Promise<void> {
    const now = Date.now();
    await this.db.query("DELETE FROM mr_usage WHERE window_start < ?", [
      now - 3 * DAY_MS,
    ]);
    await this.db.query(
      "DELETE FROM mr_usage WHERE window_start < ? AND bucket LIKE '%|minute'",
      [now - 10 * 60_000],
    );
    await this.db.query("DELETE FROM mr_idempotency WHERE created_at < ?", [
      now - DAY_MS,
    ]);
    await this.db.query("DELETE FROM mr_samples WHERE created_at < ?", [
      now - 30 * DAY_MS,
    ]);
    await this.db.query(
      "DELETE FROM mr_trials WHERE sample_id NOT IN (SELECT id FROM mr_samples)",
    );
    await this.db.query("DELETE FROM mr_evidence WHERE day < ?", [
      dayKey(now - 90 * DAY_MS),
    ]);
  }
}

function toUsage(row: Row): [string, UsageTotals] {
  return [
    usageKey(String(row.bucket), num(row.window_start)),
    { requests: num(row.requests), tokens: num(row.tokens), units: num(row.units) },
  ];
}

function toKey(row: Row): ApiKeyRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    keyHash: String(row.key_hash),
    keyPrefix: String(row.key_prefix),
    rateLimitRpm: num(row.rate_limit_rpm),
    revoked: num(row.revoked) === 1,
    lastUsedAt: numOrNull(row.last_used_at),
    createdAt: num(row.created_at),
  };
}

function toRequest(row: Row): RequestRecord {
  return {
    id: String(row.id),
    createdAt: num(row.created_at),
    keyId: textOrNull(row.key_id),
    taskType: String(row.task_type),
    classifier: String(row.classifier),
    provider: String(row.provider),
    model: String(row.model),
    priority: String(row.priority),
    reason: String(row.reason),
    status: String(row.status) as RequestRecord["status"],
    verification: parseJson<Verification>(row.verification, {
      status: "unchecked",
      checks: [],
    }),
    latencyMs: num(row.latency_ms),
    inputTokens: num(row.input_tokens),
    outputTokens: num(row.output_tokens),
    promptHash: String(row.prompt_hash),
    promptLength: num(row.prompt_length),
    promptText: textOrNull(row.prompt_text),
    responseText: textOrNull(row.response_text),
    trace: parseJson<unknown>(row.trace, []),
    error: textOrNull(row.error),
    feedback: numOrNull(row.feedback),
  };
}
