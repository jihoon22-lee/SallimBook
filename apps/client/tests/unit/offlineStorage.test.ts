import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearOfflineCache,
  loadAllCachedQueries,
  loadOfflineMember,
  saveCachedQuery,
  saveOfflineMember,
} from "../../src/platform/offlineCache.ts";

const member = {
  household_id: "house",
  member_id: "member",
  display_name: "합성 구성원",
  user_id: "user",
  role: "owner" as const,
};
const query = ["overview", "2025-02"];

// Simulate event ordering and failures that cannot reliably be forced on a device.
// The API/browser suite exercises the same operations with Chromium IndexedDB.
function withDatabase(
  mode: "normal" | "denied" | "openError" | "txError" | "readError" | "abort" = "normal",
) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const rows = new Map<string, unknown>();
  const mock = {
    open() {
      if (mode === "denied") throw new Error("disabled");
      const db = {
        objectStoreNames: { contains: () => false },
        createObjectStore() {},
        close() {},
        transaction(_store: string, access: string) {
          if (mode === "txError") throw new Error("transaction unavailable");
          const tx = {
            oncomplete: () => {},
            onerror: () => {},
            onabort: () => {},
            objectStore() {
              return {
                put(value: unknown, key: string) {
                  rows.set(key, structuredClone(value));
                },
                clear() {
                  rows.clear();
                },
                get(key: string) {
                  const req = { result: rows.get(key), onsuccess: () => {}, onerror: () => {} };
                  queueMicrotask(() => (mode === "readError" ? req.onerror() : req.onsuccess()));
                  return req;
                },
                openCursor() {
                  const entries = [...rows.entries()];
                  const req: { result: unknown; onsuccess: () => void; onerror: () => void } = {
                    result: null,
                    onsuccess: () => {},
                    onerror: () => {},
                  };
                  const advance = () =>
                    queueMicrotask(() => {
                      if (mode === "readError") {
                        req.onerror();
                        return;
                      }
                      const pair = entries.shift();
                      req.result = pair
                        ? { key: pair[0], value: pair[1], continue: advance }
                        : null;
                      req.onsuccess();
                    });
                  advance();
                  return req;
                },
              };
            },
          };
          if (mode === "abort" || access === "readwrite")
            queueMicrotask(() => (mode === "abort" ? tx.onabort() : tx.oncomplete()));
          return tx;
        },
      };
      const req = { result: db, onsuccess: () => {}, onupgradeneeded: () => {}, onerror: () => {} };
      queueMicrotask(() => {
        if (mode === "openError") {
          req.onerror();
          return;
        }
        req.onupgradeneeded();
        req.onsuccess();
      });
      return req;
    },
  };
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: mock });
  return {
    rows,
    restore: () => {
      if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
      else Reflect.deleteProperty(globalThis, "indexedDB");
    },
  };
}

test("persists only safe rows and restores only a matching household", async (t) => {
  const { rows, restore } = withDatabase();
  t.after(restore);
  const extra = { ...member, extra: "excluded" };
  await saveOfflineMember(extra);
  assert.deepEqual(await loadOfflineMember(), member);
  const hash = JSON.stringify(query);
  await saveCachedQuery(hash, query, { amount_krw: "0" }, "house");
  await saveCachedQuery("wrong", ["assets"], {}, "");
  await saveCachedQuery("excluded", ["insurance", "workspace"], {}, "house");
  await saveCachedQuery("private", ["overview"], { nested: [{ diagnosis_note: null }] }, "house");
  assert.deepEqual([...rows.keys()], ["__member__", hash, "__meta__"]);
  rows.set("older", { queryKey: query, data: [], updatedAt: 1 });
  rows.set("mixed", { queryKey: query, householdId: "other", data: [], updatedAt: 1 });
  rows.set("forbidden", {
    queryKey: query,
    householdId: "house",
    data: { account_number: null },
    updatedAt: 1,
  });
  const restored = await loadAllCachedQueries("house");
  assert.equal(restored.entries.length, 1);
  assert.deepEqual(restored.entries[0]?.data, { amount_krw: "0" });
  assert.ok(restored.lastSyncedAt);
  assert.equal((await loadAllCachedQueries("other")).householdMismatch, true);
  assert.deepEqual((await loadAllCachedQueries("")).entries, []);
  rows.set("__meta__", { householdId: "other" });
  assert.equal((await loadAllCachedQueries("house")).householdMismatch, true);
  rows.set("__member__", { member_id: "wrong" });
  assert.equal(await loadOfflineMember(), null);
  await clearOfflineCache();
  assert.equal(rows.size, 0);
});

test("a delayed open cannot repopulate the store after logout", async (t) => {
  const { rows, restore } = withDatabase();
  t.after(restore);
  const pending = saveCachedQuery("old", query, { count: 1 }, "house");
  const staleMember = saveOfflineMember(member);
  const reading = loadAllCachedQueries("house");
  const current = loadOfflineMember();
  await clearOfflineCache();
  await Promise.all([pending, staleMember]);
  assert.deepEqual((await reading).entries, []);
  assert.equal(await current, null);
  assert.equal(rows.size, 0);
  await saveOfflineMember({ ...member, household_id: "new" });
  assert.equal((await loadOfflineMember())?.household_id, "new");
});

test("blocked storage and aborted reads do not block login or logout", async () => {
  for (const mode of ["denied", "openError", "txError", "readError", "abort"] as const) {
    const { restore } = withDatabase(mode);
    try {
      await saveCachedQuery("hash", query, {}, "house");
      await saveOfflineMember(member);
      assert.deepEqual(await loadAllCachedQueries("house"), { entries: [], lastSyncedAt: null });
      assert.equal(await loadOfflineMember(), null);
      await clearOfflineCache();
    } finally {
      restore();
    }
  }
  if (typeof indexedDB === "undefined") {
    assert.equal(await loadOfflineMember(), null);
    assert.deepEqual((await loadAllCachedQueries("house")).entries, []);
  }
});

test("the saved home summary leaves out the insurer's note and still opens an older copy", async (t) => {
  const { restore } = withDatabase();
  t.after(restore);
  const attention = [
    { kind: "claim_documents", title: "합성 사건 청구 서류", detail: "합성 보완 메모" },
    { kind: "replacement", title: "합성 필터 교체", detail: "합성 정수기, 재고 1개" },
  ];
  await saveCachedQuery("new", ["overview", "2026-12"], { month: "2026-12", attention }, "house");
  await saveCachedQuery("old", ["overview", "2026-11"], { month: "2026-11" }, "house");
  const { entries } = await loadAllCachedQueries("house");
  assert.deepEqual(
    entries.map((entry) => entry.data),
    [
      { month: "2026-12", attention: [{ ...attention[0], detail: null }, attention[1]] },
      { month: "2026-11" },
    ],
  );
  // The screen in use keeps showing the note.
  assert.equal(attention[0]!.detail, "합성 보완 메모");
});
