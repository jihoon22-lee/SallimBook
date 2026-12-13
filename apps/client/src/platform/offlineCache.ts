import { useSyncExternalStore } from "react";

const DB_NAME = "sallimbook_readonly_cache_v2";
const STORE_NAME = "queries";
const META_KEY = "__meta__";
const MEMBER_KEY = "__member__";

export interface OfflineMemberSnapshot {
  member_id: string;
  household_id: string;
  user_id: string;
  display_name: string;
  role: "owner" | "member";
}

/**
 * Whitelist of non-sensitive read-only query key prefixes eligible for offline caching.
 * Sensitive endpoints (card stored details, account/policy number reveal, auth tokens)
 * are NEVER stored here.
 */
const SAFE_QUERY_PREFIXES = new Set([
  "overview",
  "trends",
  "people",
  "assets",
  "accounts",
  "cards",
  "asset-month",
  "comparison",
  "expense-plans",
  "expense-calendar",
  "income",
  "insurance",
  "homecare",
  "annual-report",
  "activity",
]);

const SAFE_INSURANCE_SUBKEYS = new Set(["cases", "policies", "payouts", "case-summary"]);

export function isCacheableQueryKey(queryKey: readonly unknown[]): boolean {
  const first = queryKey[0];
  if (typeof first !== "string" || !SAFE_QUERY_PREFIXES.has(first)) return false;
  if (first === "insurance") {
    const second = queryKey[1];
    if (typeof second !== "string" || !SAFE_INSURANCE_SUBKEYS.has(second)) {
      return false;
    }
  }
  const serialized = JSON.stringify(queryKey).toLowerCase();
  if (
    serialized.includes("reveal") ||
    serialized.includes("secret") ||
    serialized.includes("stored-details") ||
    serialized.includes("cvc")
  ) {
    return false;
  }
  return true;
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export interface CachedEntry {
  queryKey: readonly unknown[];
  data: unknown;
  updatedAt: number;
  householdId?: string;
}

export async function saveCachedQuery(
  queryHash: string,
  queryKey: readonly unknown[],
  data: unknown,
  householdId?: string | null,
): Promise<void> {
  if (!isCacheableQueryKey(queryKey) || !householdId) return;
  const db = await openCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const now = Date.now();
      store.put({ queryKey, data, updatedAt: now, householdId } satisfies CachedEntry, queryHash);
      store.put({ lastSyncedAt: now, householdId }, META_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadAllCachedQueries(expectedHouseholdId?: string): Promise<{
  entries: CachedEntry[];
  lastSyncedAt: number | null;
  householdMismatch?: boolean;
}> {
  const db = await openCacheDb();
  if (!db) return { entries: [], lastSyncedAt: null };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const entries: CachedEntry[] = [];
      let lastSyncedAt: number | null = null;
      let storedHouseholdId: string | null = null;
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          if (cursor.key === META_KEY) {
            const val = cursor.value as { lastSyncedAt?: number; householdId?: string } | undefined;
            if (typeof val?.lastSyncedAt === "number") lastSyncedAt = val.lastSyncedAt;
            if (typeof val?.householdId === "string") storedHouseholdId = val.householdId;
          } else if (cursor.key === MEMBER_KEY) {
            const val = cursor.value as OfflineMemberSnapshot | undefined;
            if (typeof val?.household_id === "string") storedHouseholdId = val.household_id;
          } else {
            const val = cursor.value as CachedEntry | undefined;
            if (val && Array.isArray(val.queryKey) && isCacheableQueryKey(val.queryKey)) {
              if (
                !expectedHouseholdId ||
                !val.householdId ||
                val.householdId === expectedHouseholdId
              ) {
                entries.push(val);
              }
            }
          }
          cursor.continue();
        } else {
          db.close();
          if (
            expectedHouseholdId &&
            storedHouseholdId &&
            storedHouseholdId !== expectedHouseholdId
          ) {
            resolve({ entries: [], lastSyncedAt: null, householdMismatch: true });
            return;
          }
          resolve({ entries, lastSyncedAt });
        }
      };
      cursorReq.onerror = () => {
        db.close();
        resolve({ entries: [], lastSyncedAt: null });
      };
    } catch {
      db.close();
      resolve({ entries: [], lastSyncedAt: null });
    }
  });
}

export async function saveOfflineMember(member: OfflineMemberSnapshot): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(
        {
          member_id: member.member_id,
          household_id: member.household_id,
          user_id: member.user_id,
          display_name: member.display_name,
          role: member.role,
        } satisfies OfflineMemberSnapshot,
        MEMBER_KEY,
      );
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadOfflineMember(): Promise<OfflineMemberSnapshot | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(MEMBER_KEY);
      req.onsuccess = () => {
        const val = req.result as OfflineMemberSnapshot | undefined;
        db.close();
        resolve(
          val && typeof val.member_id === "string" && typeof val.display_name === "string"
            ? val
            : null,
        );
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function clearOfflineCache(): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

function subscribeOnline(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

export function useOnlineStatus(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => (typeof navigator !== "undefined" ? navigator.onLine : true),
    () => true,
  );
}
