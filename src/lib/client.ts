"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export async function readError(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return new ApiError(
    typeof body?.error === "string" ? body.error : `The server answered with ${response.status}.`,
    response.status,
  );
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: options.body === undefined ? {} : { "Content-Type": "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError("ModelRoute is not reachable. Check that the server is running.", 0);
  }
  if (!response.ok) throw await readError(response);
  return (await response.json()) as T;
}

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong.";

const neverChanges = () => () => undefined;

/** Something only the browser knows. The server renders the fallback. */
export const useBrowserValue = <T extends string | boolean>(read: () => T, fallback: T): T =>
  useSyncExternalStore(neverChanges, read, () => fallback);

/** The last good copy of each path, so returning to a tab shows it at once. */
const remembered = new Map<string, unknown>();
const MAX_REMEMBERED = 20;

function remember(path: string, data: unknown) {
  // Put last, so the one dropped is the one not updated for longest.
  remembered.delete(path);
  remembered.set(path, data);
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
}
const recall = <T>(path: string) => (remembered.get(path) as T | undefined) ?? null;

const underway = new Map<string, Promise<unknown>>();

/** Pages that open together, or twice as React does in development, share one request. */
function apiOnce<T>(path: string): Promise<T> {
  const existing = underway.get(path) as Promise<T> | undefined;
  if (existing) return existing;
  const request = api<T>(path).finally(() => underway.delete(path));
  underway.set(path, request);
  return request;
}

/**
 * Load JSON and ignore stale replies. The last good copy is shown while a new
 * one is fetched, including when a page is opened again.
 */
export function useApi<T>(path: string) {
  const [state, setState] = useState<{ path: string; data: T | null; error: string | null }>(
    () => ({ path, data: recall<T>(path), error: null }),
  );
  const latest = useRef(0);

  const load = useCallback(async (get: (path: string) => Promise<T>) => {
    const ticket = ++latest.current;
    try {
      const data = await get(path);
      if (ticket === latest.current) {
        remember(path, data);
        setState({ path, data, error: null });
      }
    } catch (error) {
      if (ticket === latest.current) {
        setState(() => ({ path, data: recall<T>(path), error: errorText(error) }));
      }
    }
  }, [path]);

  useEffect(() => {
    const tickets = latest;
    void load(apiOnce);
    return () => {
      // Whatever is still in flight belongs to a page that has gone.
      tickets.current++;
    };
  }, [load]);

  // Always a new request, since something has usually just changed.
  const reload = useCallback(() => load(api), [load]);
  const setData = useCallback(
    (data: T) => {
      latest.current++;
      remember(path, data);
      setState({ path, data, error: null });
    },
    [path],
  );
  // After a change of path, a remembered copy beats the earlier path's data.
  const known = state.path === path ? null : recall<T>(path);
  return {
    data: known ?? state.data,
    error: state.error,
    /** True when what is shown belongs to an earlier path. */
    stale: state.path !== path && !known,
    reload,
    setData,
  };
}
