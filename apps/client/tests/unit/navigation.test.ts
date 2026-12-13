import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canGoBackWithinApp,
  consumeModalBackHandler,
  isRemindersOptedIn,
  isTopModalBackHandler,
  registerModalBackHandler,
  setRemindersOptedIn,
} from "../../src/platform/navigation.ts";

describe("modal back stack and navigation helpers", () => {
  it("dispatches modal back handlers in strict LIFO order", () => {
    const closed: string[] = [];
    const closeA = () => closed.push("A");
    const closeB = () => closed.push("B");

    const unregA = registerModalBackHandler(closeA);
    assert.equal(isTopModalBackHandler(closeA), true);

    const unregB = registerModalBackHandler(closeB);
    assert.equal(isTopModalBackHandler(closeA), false);
    assert.equal(isTopModalBackHandler(closeB), true);

    assert.equal(consumeModalBackHandler(), true);
    assert.deepEqual(closed, ["B"]);
    unregB();

    assert.equal(isTopModalBackHandler(closeA), true);
    assert.equal(consumeModalBackHandler(), true);
    assert.deepEqual(closed, ["B", "A"]);
    unregA();

    assert.equal(consumeModalBackHandler(), false);
  });

  it("validates router history idx for in-app back navigation", () => {
    assert.equal(canGoBackWithinApp({ idx: 2 }), true);
    assert.equal(canGoBackWithinApp({ idx: 0 }), false);
    assert.equal(canGoBackWithinApp({ idx: -1 }), false);
    assert.equal(canGoBackWithinApp({ idx: 1.5 }), false);
    assert.equal(canGoBackWithinApp(null), false);
    assert.equal(canGoBackWithinApp({}), false);
  });

  it("reads both legacy '1' and canonical 'true' for reminder opt-in", () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    };
    try {
      assert.equal(isRemindersOptedIn(), false);
      store.set("sallimbook_reminders_enabled", "1");
      assert.equal(isRemindersOptedIn(), true);
      setRemindersOptedIn(false);
      assert.equal(isRemindersOptedIn(), false);
      setRemindersOptedIn(true);
      assert.equal(isRemindersOptedIn(), true);
      assert.equal(store.get("sallimbook_reminders_enabled"), "true");
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });
});
