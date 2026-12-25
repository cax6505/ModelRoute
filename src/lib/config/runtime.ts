/**
 * Where ModelRoute is running and which keys it can use.
 *
 * Provider keys come from environment variables first, then from a local file
 * written by the Models page (never available on Vercel, which has no
 * persistent disk).
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { ProviderName } from "@/lib/core/types";
import { PROVIDERS } from "@/lib/providers/catalog";

export const isServerless = () => Boolean(process.env.VERCEL);

/**
 * Local mode means "running on your own machine": requests from this computer
 * need no sign-in. `npm run dev` always counts. A production build must opt in,
 * which the `modelroute` command does unless a password was given to it.
 */
export function isLocalMode(): boolean {
  if (isServerless()) return false;
  if (process.env.NODE_ENV !== "production") return true;
  return process.env.MODELROUTE_LOCAL === "1" && !process.env.MODELROUTE_DASHBOARD_API_KEY;
}

export function dataDir(): string {
  if (process.env.MODELROUTE_DATA_DIR) return process.env.MODELROUTE_DATA_DIR;
  if (isServerless()) return "/tmp/modelroute";
  if (process.env.MODELROUTE_LOCAL === "1") {
    return path.join(/* turbopackIgnore: true */ homedir(), ".modelroute");
  }
  return path.join(/* turbopackIgnore: true */ process.cwd(), ".modelroute");
}

export function ensureDataDir(): string {
  const dir = dataDir();
  if (!existsSync(/* turbopackIgnore: true */ dir)) mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true, mode: 0o700 });
  return dir;
}

export const canSaveKeys = () => !isServerless();

const keysFile = () => path.join(/* turbopackIgnore: true */ dataDir(), "keys.json");

function readSavedKeys(): Record<string, string> {
  if (!canSaveKeys()) return {};
  try {
    return JSON.parse(readFileSync(/* turbopackIgnore: true */ keysFile(), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

export function saveKeys(values: Record<string, string | null>): void {
  if (!canSaveKeys()) throw new Error("Keys cannot be saved on this host.");
  const keys = readSavedKeys();
  for (const [name, value] of Object.entries(values)) {
    if (value) keys[name] = value;
    else delete keys[name];
  }
  ensureDataDir();
  writeFileSync(/* turbopackIgnore: true */ keysFile(), JSON.stringify(keys, null, 2), { mode: 0o600 });
  chmodSync(/* turbopackIgnore: true */ keysFile(), 0o600);
}

/** Placeholder values from .env.example must not count as real keys. */
const isPlaceholder = (value: string) =>
  /your[_-]|_here$|replace-with/i.test(value);

export interface ProviderCredentials {
  configured: boolean;
  source: "none-needed" | "environment" | "saved" | "missing";
  values: Record<string, string>;
}

export function providerCredentials(name: ProviderName): ProviderCredentials {
  const required = PROVIDERS[name].env;
  if (required.length === 0) {
    const off = process.env.MODELROUTE_KEYLESS === "off";
    return { configured: !off, source: "none-needed", values: {} };
  }
  const pick = (source: Record<string, string | undefined>) => {
    const values: Record<string, string> = {};
    for (const key of required) {
      const value = source[key]?.trim();
      if (!value || isPlaceholder(value)) return null;
      values[key] = value;
    }
    return values;
  };
  const fromEnv = pick(process.env);
  if (fromEnv) return { configured: true, source: "environment", values: fromEnv };
  const saved = pick(readSavedKeys());
  if (saved) return { configured: true, source: "saved", values: saved };
  return { configured: false, source: "missing", values: {} };
}
