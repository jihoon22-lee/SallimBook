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
  householdId: string;
}

// A clear invalidates opens in flight. Transactions already started finish before the
// clear on the same store. An old completion must never erase a new household's data.
let cacheEpoch = 0;
const restrictedFields = new Set([
  "diagnosis_note",
  "account_number",
  "card_number",
  "policy_number",
  "cvc",
  "pan",
  "csrf_token",
  "access_token",
  "refresh_token",
  "password",
]);
function safePayload(value: unknown): boolean {
  if (value === null || typeof value !== "object") return true;
  return Object.entries(value).every(
    ([field, child]) => !restrictedFields.has(field) && safePayload(child),
  );
}

/** What the phone keeps. An insurer's note about missing papers stays on the server. */
export function offlineCopy(queryKey: readonly unknown[], data: unknown): unknown {
  const attention = (data as { attention?: { kind: string; detail: string | null }[] } | null)
    ?.attention;
  if (queryKey[0] !== "overview" || !attention) return data;
  return {
    ...(data as object),
    attention: attention.map((item) =>
      item.kind === "claim_documents" ? { ...item, detail: null } : item,
    ),
  };
}

async function writeCache(change: (store: IDBObjectStore) => void) {
  const epoch = cacheEpoch;
  const db = await openCacheDb();
  if (!db) return;
  if (epoch !== cacheEpoch) {
    db.close();
    return;
  }
  return new Promise<void>((resolve) => {
    const done = () => {
      db.close();
      resolve();
    };
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.oncomplete = tx.onabort = tx.onerror = done;
      change(tx.objectStore(STORE_NAME));
    } catch {
      done();
    }
  });
}

export async function saveCachedQuery(
  queryHash: string,
  queryKey: readonly unknown[],
  data: unknown,
  householdId: string,
): Promise<void> {
  if (!householdId || !isCacheableQueryKey(queryKey) || !safePayload(data)) return;
  return writeCache((store) => {
    const now = Date.now();
    store.put(
      {
        queryKey,
        data: offlineCopy(queryKey, data),
        updatedAt: now,
        householdId,
      } satisfies CachedEntry,
      queryHash,
    );
    store.put({ lastSyncedAt: now, householdId }, META_KEY);
  });
}

type Snapshot = {
  entries: CachedEntry[];
  lastSyncedAt: number | null;
  householdMismatch?: boolean;
};

export async function loadAllCachedQueries(expectedHouseholdId: string): Promise<Snapshot> {
  const empty: Snapshot = { entries: [], lastSyncedAt: null };
  if (!expectedHouseholdId) return empty;
  const epoch = cacheEpoch;
  const db = await openCacheDb();
  if (!db) return empty;
  return new Promise((resolve) => {
    const done = (result: Snapshot) => {
      db.close();
      resolve(epoch === cacheEpoch ? result : empty);
    };
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      tx.onabort = () => done(empty);
      const req = tx.objectStore(STORE_NAME).openCursor();
      const snapshot: Snapshot = { entries: [], lastSyncedAt: null };
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          done(snapshot);
          return;
        }
        const value = cursor.value;
        if (cursor.key === META_KEY || cursor.key === MEMBER_KEY) {
          const id = cursor.key === META_KEY ? value?.householdId : value?.household_id;
          if (id !== expectedHouseholdId) {
            done({ ...empty, householdMismatch: true });
            return;
          }
          if (cursor.key === META_KEY && Number.isFinite(value.lastSyncedAt))
            snapshot.lastSyncedAt = value.lastSyncedAt;
        } else if (
          value?.householdId === expectedHouseholdId &&
          Array.isArray(value.queryKey) &&
          Number.isFinite(value.updatedAt) &&
          isCacheableQueryKey(value.queryKey) &&
          safePayload(value.data)
        ) {
          snapshot.entries.push(value);
        }
        cursor.continue();
      };
      req.onerror = () => done(empty);
    } catch {
      done(empty);
    }
  });
}

function memberSnapshot(value: OfflineMemberSnapshot | undefined): OfflineMemberSnapshot | null {
  if (
    !value ||
    ![value.household_id, value.user_id, value.member_id, value.display_name].every(
      (v) => typeof v === "string" && v.length > 0,
    ) ||
    (value.role !== "owner" && value.role !== "member")
  )
    return null;
  const { member_id, household_id, user_id, display_name, role } = value;
  return { member_id, household_id, user_id, display_name, role };
}

export async function saveOfflineMember(member: OfflineMemberSnapshot): Promise<void> {
  const safe = memberSnapshot(member);
  if (safe) await writeCache((store) => store.put(safe, MEMBER_KEY));
}
export async function loadOfflineMember(): Promise<OfflineMemberSnapshot | null> {
  const epoch = cacheEpoch;
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const done = (member: OfflineMemberSnapshot | null) => {
      db.close();
      resolve(epoch === cacheEpoch ? member : null);
    };
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      tx.onabort = () => done(null);
      const req = tx.objectStore(STORE_NAME).get(MEMBER_KEY);
      req.onsuccess = () => done(memberSnapshot(req.result));
      req.onerror = () => done(null);
    } catch {
      done(null);
    }
  });
}
export async function clearOfflineCache(): Promise<void> {
  cacheEpoch++;
  await writeCache((store) => store.clear());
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
