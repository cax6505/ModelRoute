/**
 * Who may call what. There is no sign-in.
 *
 * - Owner: anyone using the server on the computer it runs on. Full control.
 * - Visitor: everyone else, on a hosted server. May try the playground, within
 *   limits, and look at models and results. Cannot change or read private data.
 * - API key: model requests only, so a leaked key cannot create more keys.
 *
 * To manage a hosted server, run ModelRoute on your own computer with the
 * same DATABASE_URL.
 */

import { createHash, randomBytes } from "node:crypto";
import { isLocalMode } from "@/lib/config/runtime";
import { logger } from "@/lib/logger";
import { getStore, usageKey } from "@/lib/store";

const log = logger.child({ component: "auth" });
const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;

export type AuthResult =
  | { ok: true; method: "local" | "visitor" | "key"; keyId: string | null; rpm: number | null }
  | { ok: false; status: 401 | 403 | 503; error: string };

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// ─── Request origin ──────────────────────────────────────────

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function hostName(host: string | null): string {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return "";
  }
}

/** Blocks other websites from using this server through someone's browser. */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return request.headers.get("sec-fetch-site") !== "cross-site";
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

const isLoopback = (address: string) => /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(address.trim());

/** Made on this computer, and not passed on by a proxy or tunnel. */
function isLocalRequest(request: Request): boolean {
  const { headers } = request;
  const from = headers.get("x-forwarded-for");
  const forwardedHost = headers.get("x-forwarded-host");
  return (
    LOCAL_HOSTS.has(hostName(headers.get("host"))) &&
    (!forwardedHost || LOCAL_HOSTS.has(hostName(forwardedHost))) &&
    (!from || from.split(",").every(isLoopback)) &&
    !headers.has("forwarded") &&
    isSameOrigin(request)
  );
}

// ─── Guards ──────────────────────────────────────────────────

const LOCAL_ONLY = "This server only accepts requests from this computer.";

/** For settings and anything private. */
export function authorizeOwner(request: Request): AuthResult {
  if (!isLocalMode()) {
    return {
      ok: false,
      status: 403,
      error: "This is a public site. Change its settings from your own computer.",
    };
  }
  return isLocalRequest(request)
    ? { ok: true, method: "local", keyId: null, rpm: null }
    : { ok: false, status: 403, error: LOCAL_ONLY };
}

/** For what a visitor to a hosted server may see and try. */
export function authorizeViewer(request: Request): AuthResult {
  const owner = authorizeOwner(request);
  if (owner.ok || isLocalMode()) return owner;
  return isSameOrigin(request)
    ? { ok: true, method: "visitor", keyId: null, rpm: null }
    : { ok: false, status: 403, error: "Other websites cannot use this server. Use an API key." };
}

/** For model requests. Visitors are let in only where the caller says so. */
export async function authorizeCaller(
  request: Request,
  { visitors = false }: { visitors?: boolean } = {},
): Promise<AuthResult> {
  const header = request.headers.get("authorization");
  const owner = authorizeOwner(request);
  if (owner.ok) return owner;
  if (visitors && !header) return authorizeViewer(request);

  const key = header?.match(/^Bearer\s+(mr_live_[a-f0-9]{64})$/i)?.[1];
  if (!key) {
    return {
      ok: false,
      status: isLocalMode() ? 403 : 401,
      error: isLocalMode()
        ? LOCAL_ONLY
        : header
          ? "That is not a ModelRoute API key. Keys start with mr_live_."
          : "Add an Authorization header: Bearer mr_live_…",
    };
  }
  try {
    const store = await getStore();
    const record = await store.findKey(hash(key));
    if (!record) return { ok: false, status: 401, error: "Unknown API key." };
    if (record.revoked) {
      return { ok: false, status: 401, error: "This API key was revoked." };
    }
    if (!record.lastUsedAt || Date.now() - record.lastUsedAt > MINUTE_MS) {
      await store.touchKey(record.id);
    }
    return { ok: true, method: "key", keyId: record.id, rpm: record.rateLimitRpm };
  } catch (error) {
    log.error("Key lookup failed", {
      error: error instanceof Error ? error.message : "Unknown",
    });
    return { ok: false, status: 503, error: "The database is unavailable." };
  }
}

/** The address a request came from, as reported by the host's proxy. */
export const addressOf = (request: Request) =>
  (request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "direct").slice(0, 64);

/** Count one hit and report whether it is within the limit for this window. */
export async function withinRate(
  bucket: string,
  limit: number,
  windowMs: typeof MINUTE_MS | typeof DAY_MS = MINUTE_MS,
): Promise<{ ok: boolean; remaining: number; retryAfterMs: number }> {
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const name = `${bucket}|${windowMs === MINUTE_MS ? "minute" : "day"}`;
  const store = await getStore();
  const totals = await store.addUsage([{ bucket: name, windowStart, requests: 1 }]);
  const used = totals.get(usageKey(name, windowStart))?.requests ?? 1;
  return {
    ok: used <= limit,
    remaining: Math.max(0, limit - used),
    retryAfterMs: windowStart + windowMs - now,
  };
}

export function generateApiKey() {
  const rawKey = `mr_live_${randomBytes(32).toString("hex")}`;
  return { rawKey, keyHash: hash(rawKey), keyPrefix: rawKey.slice(0, 16) };
}
