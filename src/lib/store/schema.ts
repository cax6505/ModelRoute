/**
 * Database schema. The app creates its own tables on first use, so there is
 * no SQL to paste anywhere. Statements are valid in both SQLite and Postgres.
 * Every statement has to stay safe to run again.
 */

import type { Db } from "./db";

const TABLES = [
  `CREATE TABLE IF NOT EXISTS mr_requests (
    id TEXT PRIMARY KEY,
    created_at BIGINT NOT NULL,
    key_id TEXT,
    task_type TEXT NOT NULL,
    classifier TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    priority TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL,
    verification TEXT NOT NULL,
    latency_ms INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    prompt_hash TEXT NOT NULL,
    prompt_length INTEGER NOT NULL,
    prompt_text TEXT,
    response_text TEXT,
    trace TEXT NOT NULL,
    error TEXT,
    feedback INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS mr_requests_created ON mr_requests (created_at)`,
  `CREATE TABLE IF NOT EXISTS mr_api_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    key_prefix TEXT NOT NULL,
    rate_limit_rpm INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    last_used_at BIGINT,
    created_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS mr_policies (
    task_type TEXT NOT NULL,
    priority TEXT NOT NULL,
    candidates TEXT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (task_type, priority)
  )`,
  `CREATE TABLE IF NOT EXISTS mr_usage (
    bucket TEXT NOT NULL,
    window_start BIGINT NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0,
    tokens INTEGER NOT NULL DEFAULT 0,
    units DOUBLE PRECISION NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket, window_start)
  )`,
  `CREATE TABLE IF NOT EXISTS mr_model_state (
    model_key TEXT PRIMARY KEY,
    blocked_until BIGINT,
    block_reason TEXT,
    daily_limit INTEGER,
    remaining INTEGER,
    observed_at BIGINT
  )`,
  `CREATE TABLE IF NOT EXISTS mr_evidence (
    day TEXT NOT NULL,
    task_type TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    source TEXT NOT NULL,
    trials INTEGER NOT NULL DEFAULT 0,
    passes INTEGER NOT NULL DEFAULT 0,
    latency_total BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, task_type, provider, model, source)
  )`,
  `CREATE TABLE IF NOT EXISTS mr_samples (
    id TEXT PRIMARY KEY,
    created_at BIGINT NOT NULL,
    task_type TEXT NOT NULL,
    messages TEXT NOT NULL,
    verify TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS mr_trials (
    sample_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (sample_id, provider, model)
  )`,
  `CREATE TABLE IF NOT EXISTS mr_runs (
    id TEXT PRIMARY KEY,
    started_at BIGINT NOT NULL,
    finished_at BIGINT,
    trigger_name TEXT NOT NULL,
    summary TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS mr_settings (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS mr_idempotency (
    id TEXT PRIMARY KEY,
    request_hash TEXT NOT NULL,
    response TEXT,
    created_at BIGINT NOT NULL
  )`,
];

/**
 * Earlier versions kept data in public.* tables created by hand. Copy keys
 * and history across once, and leave the old tables untouched.
 */
const LEGACY_IMPORT = `
DO $import$
BEGIN
  IF to_regclass('public.api_keys') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM mr_api_keys) THEN
    INSERT INTO mr_api_keys
      (id, name, key_hash, key_prefix, rate_limit_rpm, revoked, last_used_at, created_at)
    SELECT id::text, name, key_hash, key_prefix, rate_limit_rpm,
      CASE WHEN is_revoked THEN 1 ELSE 0 END,
      (EXTRACT(EPOCH FROM last_used_at) * 1000)::bigint,
      (EXTRACT(EPOCH FROM created_at) * 1000)::bigint
    FROM public.api_keys
    ON CONFLICT DO NOTHING;
  END IF;
  IF to_regclass('public.request_logs') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM mr_requests) THEN
    INSERT INTO mr_requests
      (id, created_at, task_type, classifier, provider, model, priority, reason,
       status, verification, latency_ms, input_tokens, output_tokens,
       prompt_hash, prompt_length, prompt_text, response_text, trace, error)
    SELECT id::text, (EXTRACT(EPOCH FROM created_at) * 1000)::bigint, task_type,
      classifier_mode, provider, model, priority, routing_reason, status,
      '{"status":"unchecked","checks":[]}', latency_ms, input_tokens,
      output_tokens, prompt_hash, prompt_length, prompt_text, response_text,
      '[]', error_message
    FROM public.request_logs
    ORDER BY created_at DESC LIMIT 5000
    ON CONFLICT DO NOTHING;
  END IF;
END
$import$;`;

export async function migrate(db: Db): Promise<void> {
  if (db.kind === "postgres") {
    // Supabase publishes the public schema over its REST API. Row level
    // security with no policies keeps these tables private to the app.
    const secured = TABLES.flatMap((sql) => {
      const name = sql.match(/CREATE TABLE IF NOT EXISTS (\w+)/)?.[1];
      return name
        ? [sql, `ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY`]
        : [sql];
    });
    // One batch is one transaction; the lock stops two servers racing.
    await db.exec(
      [
        "BEGIN",
        "SELECT pg_advisory_xact_lock(724188)",
        ...secured,
        LEGACY_IMPORT.trim().replace(/;$/, ""),
        "COMMIT",
      ].join(";\n") + ";",
    );
    return;
  }
  for (const sql of TABLES) await db.exec(sql);
}
