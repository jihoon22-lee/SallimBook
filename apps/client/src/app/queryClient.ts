import { MutationCache, QueryClient } from "@tanstack/react-query";
import {
  clearOfflineCache,
  isCacheableQueryKey,
  loadAllCachedQueries,
  saveCachedQuery,
} from "../platform/offlineCache";
import { setCachedSession, writeAttempts } from "../platform/writePolicy";
import { requireOnlineWrite, toApiError } from "../platform/api";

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
    onMutate: requireOnlineWrite,
    onError(error) {
      const err = toApiError(error);
      if (err.status === 409) {
        // Immediately refresh active queries on optimistic-locking conflicts so edits recover without waiting for staleTime.
        void queryClient.invalidateQueries({ type: "active" });
      }
    },
  }),
  defaultOptions: {
    // Run the guard immediately, including while offline. Never queue a write for reconnect.
    mutations: { networkMode: "always", retry: false },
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
    const householdId = activeHouseholdId;
    const now = Date.now();
    setLastSyncedAt(now);
    void saveCachedQuery(
      event.query.queryHash,
      event.query.queryKey,
      event.query.state.data,
      householdId,
    );
  }
});

let hydratedForHousehold: string | null = null;

export async function hydrateOfflineCache(targetHousehold: string): Promise<void> {
  if (!targetHousehold) throw new Error("가계 정보를 확인해 주세요.");
  if (activeHouseholdId && activeHouseholdId !== targetHousehold) await resetAllClientCaches();
  activeHouseholdId = targetHousehold;
  if (targetHousehold && hydratedForHousehold === targetHousehold) return;
  const gen = cacheGeneration;
  const { entries, lastSyncedAt, householdMismatch } = await loadAllCachedQueries(targetHousehold);
  if (gen !== cacheGeneration) return;
  if (householdMismatch) {
    await clearOfflineCache();
    hydratedForHousehold = targetHousehold;
    setLastSyncedAt(null);
    return;
  }
  hydratedForHousehold = targetHousehold;
  if (lastSyncedAt) setLastSyncedAt(lastSyncedAt);
  hydrating = true;
  try {
    for (const entry of entries) {
      if (!queryClient.getQueryData(entry.queryKey)) {
        queryClient.setQueryData(entry.queryKey, entry.data, { updatedAt: entry.updatedAt });
        // IndexedDB retains the last successful read, not invalidations caused by later edits.
        // Display it immediately but always revalidate when the query is next observed online.
        void queryClient.invalidateQueries({
          queryKey: entry.queryKey,
          exact: true,
          refetchType: "none",
        });
      }
    }
  } finally {
    hydrating = false;
  }
}

export async function resetAllClientCaches(): Promise<void> {
  cacheGeneration += 1;
  setCachedSession(false);
  writeAttempts.clear();
  activeHouseholdId = null;
  hydratedForHousehold = null;
  await queryClient.cancelQueries();
  queryClient.clear();
  setLastSyncedAt(null);
  await clearOfflineCache();
}
