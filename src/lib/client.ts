"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/** Fired when the server says the session has ended. */
export const SIGNED_OUT = "modelroute:signed-out";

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
  if (response.status === 401) window.dispatchEvent(new Event(SIGNED_OUT));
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

/** Load JSON, keep the last good copy while reloading, and ignore stale replies. */
export function useApi<T>(path: string) {
  const [state, setState] = useState<{ path: string; data: T | null; error: string | null }>({
    path,
    data: null,
    error: null,
  });
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const data = await api<T>(path);
      if (ticket === latest.current) setState({ path, data, error: null });
    } catch (error) {
      if (ticket === latest.current) {
        setState((previous) => ({
          path,
          data: previous.path === path ? previous.data : null,
          error: errorText(error),
        }));
      }
    }
  }, [path]);

  useEffect(() => {
    const tickets = latest;
    void load();
    return () => {
      // Whatever is still in flight belongs to a page that has gone.
      tickets.current++;
    };
  }, [load]);

  const setData = useCallback(
    (data: T) => {
      latest.current++;
      setState({ path, data, error: null });
    },
    [path],
  );
  return {
    data: state.data,
    error: state.error,
    /** True when what is shown belongs to an earlier path. */
    stale: state.path !== path,
    reload: load,
    setData,
  };
}
