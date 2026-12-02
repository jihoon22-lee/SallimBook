import { QueryClient } from "@tanstack/react-query";
import {
  clearOfflineCache,
  isCacheableQueryKey,
  loadAllCachedQueries,
  saveCachedQuery,
} from "../platform/offlineCache";
import { toApiError } from "../platform/api";

let lastSyncedAtValue: number | null = null;
const syncListeners = new Set<() => void>();

export function getLastSyncedAt(): number | null {
  return lastSyncedAtValue;
}

export function subscribeLastSyncedAt(listener: () => void): () => void {
  syncListeners.add(listener);
  return () => syncListeners.delete(listener);
}

function setLastSyncedAt(ts: number | null) {
  lastSyncedAtValue = ts;
  syncListeners.forEach((l) => l());
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 1000 * 60 * 60 * 24,
      refetchOnWindowFocus: false,
      retry(failureCount, error) {
        const err = toApiError(error);
        if (err.status >= 400 && err.status < 500) return false;
        if (
          err.code === "APP_LOCKED" ||
          err.code === "REQUEST_CANCELLED" ||
          err.code === "AUTH_CANCELLED"
        ) {
          return false;
        }
        return failureCount < 1;
      },
    },
  },
});

// Persist safe read-only queries into IndexedDB automatically when they succeed
queryClient.getQueryCache().subscribe((event) => {
  if (
    event.type === "updated" &&
    event.action.type === "success" &&
    isCacheableQueryKey(event.query.queryKey)
  ) {
    const now = Date.now();
    setLastSyncedAt(now);
    void saveCachedQuery(event.query.queryHash, event.query.queryKey, event.query.state.data);
  }
});

let hydrated = false;

export async function hydrateOfflineCache(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  const { entries, lastSyncedAt } = await loadAllCachedQueries();
  if (lastSyncedAt) setLastSyncedAt(lastSyncedAt);
  for (const entry of entries) {
    if (!queryClient.getQueryData(entry.queryKey)) {
      queryClient.setQueryData(entry.queryKey, entry.data, { updatedAt: entry.updatedAt });
    }
  }
}

export async function resetAllClientCaches(): Promise<void> {
  hydrated = false;
  queryClient.clear();
  setLastSyncedAt(null);
  await clearOfflineCache();
}
