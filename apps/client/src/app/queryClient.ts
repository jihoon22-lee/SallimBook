import { MutationCache, QueryClient } from "@tanstack/react-query";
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
  mutationCache: new MutationCache({
    onError(error) {
      const err = toApiError(error);
      if (err.status === 409) {
        // Immediately refresh active queries on optimistic-locking conflicts so edits recover without waiting for staleTime.
        void queryClient.invalidateQueries({ type: "active" });
      }
    },
  }),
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

let activeHouseholdId: string | null = null;
let cacheGeneration = 0;
let hydrating = false;

// Persist safe read-only queries into IndexedDB automatically when they succeed
queryClient.getQueryCache().subscribe((event) => {
  if (
    !hydrating &&
    activeHouseholdId &&
    event.type === "updated" &&
    event.action.type === "success" &&
    isCacheableQueryKey(event.query.queryKey)
  ) {
    const gen = cacheGeneration;
    const householdId = activeHouseholdId;
    const now = Date.now();
    setLastSyncedAt(now);
    void saveCachedQuery(
      event.query.queryHash,
      event.query.queryKey,
      event.query.state.data,
      householdId,
    ).then(() => {
      if (gen !== cacheGeneration) {
        void clearOfflineCache();
      }
    });
  }
});

let hydratedForHousehold: string | null = null;

export async function hydrateOfflineCache(expectedHouseholdId?: string): Promise<void> {
  if (expectedHouseholdId) {
    activeHouseholdId = expectedHouseholdId;
  }
  const targetHousehold = expectedHouseholdId ?? activeHouseholdId;
  if (targetHousehold && hydratedForHousehold === targetHousehold) return;
  const gen = cacheGeneration;
  const { entries, lastSyncedAt, householdMismatch } = await loadAllCachedQueries(
    targetHousehold ?? undefined,
  );
  if (gen !== cacheGeneration) return;
  if (householdMismatch) {
    await clearOfflineCache();
    hydratedForHousehold = targetHousehold ?? null;
    setLastSyncedAt(null);
    return;
  }
  hydratedForHousehold = targetHousehold ?? null;
  if (lastSyncedAt) setLastSyncedAt(lastSyncedAt);
  hydrating = true;
  try {
    for (const entry of entries) {
      if (!queryClient.getQueryData(entry.queryKey)) {
        queryClient.setQueryData(entry.queryKey, entry.data, { updatedAt: entry.updatedAt });
      }
    }
  } finally {
    hydrating = false;
  }
}

export async function resetAllClientCaches(): Promise<void> {
  cacheGeneration += 1;
  activeHouseholdId = null;
  hydratedForHousehold = null;
  await queryClient.cancelQueries();
  queryClient.clear();
  setLastSyncedAt(null);
  await clearOfflineCache();
}
