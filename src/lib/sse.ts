export interface ServerEvent {
  name: string;
  data: unknown;
}

/** Parse a server-sent event stream whose data lines are JSON. */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ServerEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";
      if (done && buffer.trim()) parts.push(buffer);
      for (const part of parts) {
        const lines = part.split(/\r?\n/);
        const read = (field: string) =>
          lines
            .filter((line) => line.startsWith(`${field}:`))
            .map((line) => line.slice(field.length + 1).replace(/^ /, ""))
            .join("\n");
        const data = read("data");
        if (!data || data === "[DONE]") continue;
        try {
          yield { name: read("event") || "message", data: JSON.parse(data) };
        } catch {
          // A cut-off final event: the caller notices that "done" never came.
        }
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
