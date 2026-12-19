import assert from "node:assert/strict";
import { test } from "node:test";
import { WriteAttempts, canWrite, setCachedSession } from "../../src/platform/writePolicy.ts";

test("A lost response keeps its key across retries until the outcome is known", () => {
  const attempts = new WriteAttempts();
  const first = attempts.begin("income", "one")!;
  assert.equal(attempts.begin("income", "concurrent"), null);
  first.finish("uncertain");
  assert.equal(attempts.pending(), 1);
  const retry = attempts.begin("income", "two")!;
  assert.equal(retry.key, "one");
  retry.finish("uncertain");
  const retry2 = attempts.begin("income", "three")!;
  assert.equal(retry2.key, "one");
  retry2.finish("settled");
  assert.equal(attempts.pending(), 0);
  assert.equal(attempts.begin("income", "four")!.key, "four");
});
test("Late responses cannot revive cleared attempts or change another operation", () => {
  const store = new WriteAttempts();
  const first = store.begin("income", "one")!;
  const other = store.begin("stock", "two")!;
  other.finish("uncertain");
  store.clear();
  first.finish("uncertain");
  assert.equal(store.pending(), 0);
  assert.equal(store.begin("stock", "fresh")!.key, "fresh");
});

test("a cached member stays read-only until the online session is verified", () => {
  try {
    setCachedSession(true);
    assert.equal(canWrite(), false);
    setCachedSession(false);
    assert.equal(canWrite(), true);
  } finally {
    setCachedSession(false);
  }
});

test("acknowledging uncertain responses preserves active writes and updates the banner", () => {
  const store = new WriteAttempts();
  const notifications: number[] = [];
  const unlisten = store.subscribe(() => notifications.push(store.pending()));
  const first = store.begin("income", "initial")!;
  const stock = store.begin("stock", "active")!;
  first.finish("uncertain");
  assert.equal(notifications.at(-1), 1);
  store.acknowledge();
  assert.equal(notifications.at(-1), 0);
  assert.equal(store.begin("stock", "concurrent"), null);
  assert.equal(store.begin("income", "new")!.key, "new");
  unlisten();
  stock.finish("uncertain");
  assert.equal(store.pending(), 1);
  assert.equal(notifications.at(-1), 0);
});
