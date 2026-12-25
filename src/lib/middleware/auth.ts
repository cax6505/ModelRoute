/**
 * Who may call what.
 *
 * - Dashboard and settings: a signed session cookie.
 * - Model requests: an API key, or the dashboard session.
 * - Local mode: no sign-in for requests made on this machine.
 *
 * API keys cannot reach settings, so a leaked key cannot create more keys.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isLocalMode } from "@/lib/config/runtime";
import { logger } from "@/lib/logger";
import { getStore, usageKey } from "@/lib/store";

const log = logger.child({ component: "auth" });
export const SESSION_COOKIE = "modelroute_session";
const DAY_MS = 86_400_000;
const SESSION_MS = 90 * DAY_MS;
const MINUTE_MS = 60_000;

export type AuthResult =
  | { ok: true; method: "local" | "session" | "key"; keyId: string | null; rpm: number | null }
  | { ok: false; status: 401 | 403 | 503; error: string };

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function safeEqual(a: string, b: string): boolean {
  // Hash first so the comparison does not reveal the length.
  return timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest(),
  );
}

// ─── Sessions ────────────────────────────────────────────────

const sign = (payload: string, secret: string) =>
  createHmac("sha256", `modelroute-session:${secret}`).update(payload).digest("hex");

export function createSession(now = Date.now()): string {
  const secret = process.env.MODELROUTE_DASHBOARD_API_KEY ?? "";
  const payload = `${now + SESSION_MS}.${randomBytes(8).toString("hex")}`;
  return `${payload}.${sign(payload, secret)}`;
}

export function isSessionValid(token: string | undefined, now = Date.now()): boolean {
  const secret = process.env.MODELROUTE_DASHBOARD_API_KEY;
  if (!secret || !token) return false;
  const split = token.lastIndexOf(".");
  if (split < 0) return false;
  const payload = token.slice(0, split);
  if (!safeEqual(sign(payload, secret), token.slice(split + 1))) return false;
  return Number(payload.split(".")[0]) > now;
}

/** A fresh cookie when the current one is over a day old, so use keeps you signed in. */
export function renewedSession(request: Request, now = Date.now()): string | null {
  const token = readCookie(request, SESSION_COOKIE);
  if (!isSessionValid(token, now)) return null;
  const issuedAt = Number(token!.split(".")[0]) - SESSION_MS;
  return now - issuedAt > DAY_MS ? sessionCookie(createSession(now), request) : null;
}

export const matchesPassword = (value: string) => {
  const secret = process.env.MODELROUTE_DASHBOARD_API_KEY;
  return Boolean(secret) && safeEqual(value, secret!);
};

export function sessionCookie(value: string, request: Request): string {
  const secure =
    new URL(request.url).protocol === "https:" ||
    request.headers.get("x-forwarded-proto") === "https";
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${
    value ? SESSION_MS / 1000 : 0
  }${secure ? "; Secure" : ""}`;
}

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

// ─── Request origin ──────────────────────────────────────────

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function hostName(host: string | null): string {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return "";
  }
}

/** Blocks other websites from using a visitor's session or local server. */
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

/** For the dashboard and every setting. */
export function authorizeOwner(request: Request): AuthResult {
  if (isLocalMode() && isLocalRequest(request)) {
    return { ok: true, method: "local", keyId: null, rpm: null };
  }
  if (!process.env.MODELROUTE_DASHBOARD_API_KEY) {
    if (isLocalMode()) {
      return { ok: false, status: 403, error: "This server only accepts requests from this computer." };
    }
    return {
      ok: false,
      status: 503,
      error: "Set MODELROUTE_DASHBOARD_API_KEY to a long random value to open the dashboard.",
    };
  }
  if (isSessionValid(readCookie(request, SESSION_COOKIE)) && isSameOrigin(request)) {
    return { ok: true, method: "session", keyId: null, rpm: null };
  }
  return { ok: false, status: 401, error: "Sign in to the dashboard first." };
}

export interface SessionState {
  authenticated: boolean;
  /** Opened on this computer, so there is nothing to sign out of. */
  local: boolean;
  /** Why signing in is impossible, when it is. */
  problem: string | null;
}

export function sessionState(request: Request): SessionState {
  const auth = authorizeOwner(request);
  return {
    authenticated: auth.ok,
    local: auth.ok && auth.method === "local",
    // A missing password is a setup problem, not a wrong one.
    problem: !auth.ok && auth.status !== 401 ? auth.error : null,
  };
}

/** For model requests. */
export async function authorizeCaller(request: Request): Promise<AuthResult> {
  const header = request.headers.get("authorization");
  const owner = authorizeOwner(request);
  if (owner.ok) return owner;

  const key = header?.match(/^Bearer\s+(mr_live_[a-f0-9]{64})$/i)?.[1];
  if (!key) {
    return {
      ok: false,
      status: owner.status === 403 ? 403 : 401,
      error: header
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

/** Count one hit and report whether it is within the limit for this minute. */
export async function withinRate(
  bucket: string,
  limit: number,
): Promise<{ ok: boolean; remaining: number; retryAfterMs: number }> {
  const now = Date.now();
  const windowStart = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  const name = `${bucket}|minute`;
  const store = await getStore();
  const totals = await store.addUsage([{ bucket: name, windowStart, requests: 1 }]);
  const used = totals.get(usageKey(name, windowStart))?.requests ?? 1;
  return {
    ok: used <= limit,
    remaining: Math.max(0, limit - used),
    retryAfterMs: windowStart + MINUTE_MS - now,
  };
}

export function generateApiKey() {
  const rawKey = `mr_live_${randomBytes(32).toString("hex")}`;
  return { rawKey, keyHash: hash(rawKey), keyPrefix: rawKey.slice(0, 16) };
}
