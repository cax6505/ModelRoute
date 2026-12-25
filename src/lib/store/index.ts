import { openPostgres, openSqlite } from "./db";
import { migrate } from "./schema";
import { Store } from "./store";
import { isServerless } from "@/lib/config/runtime";
import { logger } from "@/lib/logger";

export * from "./store";

const log = logger.child({ component: "store" });
const globalForStore = globalThis as unknown as {
  modelrouteStore?: Promise<Store>;
};

async function open(): Promise<Store> {
  const url = process.env.DATABASE_URL;
  const db = url ? await openPostgres(url) : openSqlite();
  await migrate(db);
  const store = new Store(db);
  const cleanup = store.purge().catch((error: unknown) =>
    log.warn("Cleanup skipped", {
      error: error instanceof Error ? error.message : "Unknown",
    }),
  );
  // Nobody should wait for this, but serverless copies may stop once they answer.
  if (isServerless()) await cleanup;
  return store;
}

/** The shared store. A failed connection is retried on the next call. */
export function getStore(): Promise<Store> {
  if (!globalForStore.modelrouteStore) {
    const pending = open();
    globalForStore.modelrouteStore = pending;
    pending.catch((error: unknown) => {
      log.error("Database unavailable", {
        error: error instanceof Error ? error.message : "Unknown",
      });
      if (globalForStore.modelrouteStore === pending) {
        globalForStore.modelrouteStore = undefined;
      }
    });
  }
  return globalForStore.modelrouteStore;
}

/** Swap in a store. Used by tests. */
export function setStore(store: Store | null): void {
  globalForStore.modelrouteStore = store ? Promise.resolve(store) : undefined;
}

export function storageInfo() {
  if (process.env.DATABASE_URL) {
    return { kind: "postgres" as const, temporary: false };
  }
  return { kind: "sqlite" as const, temporary: isServerless() };
}
