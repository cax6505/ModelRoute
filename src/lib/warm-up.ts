import { providerRegistry } from "@/lib/providers/registry";
import { getStore } from "@/lib/store";

/**
 * Connect to the database and read the model lists as the server starts, so
 * the first page does not wait for them. Failures are logged where they
 * happen, and the first request tries again.
 */
export async function warmUp(): Promise<void> {
  await Promise.allSettled([getStore(), providerRegistry.availableModels()]);
}
