import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isCacheableQueryKey } from "../../src/platform/offlineCache.ts";

describe("offlineCache query allowlist and privacy boundaries", () => {
  it("allows safe read-only summary and list query keys", () => {
    assert.equal(isCacheableQueryKey(["overview", "2026-12"]), true);
    assert.equal(isCacheableQueryKey(["assets"]), true);
    assert.equal(isCacheableQueryKey(["accounts"]), true);
    assert.equal(isCacheableQueryKey(["cards"]), true);
    assert.equal(isCacheableQueryKey(["expense-calendar", "2026-12"]), true);
    assert.equal(isCacheableQueryKey(["annual-report", 2026]), true);
    assert.equal(isCacheableQueryKey(["insurance", "cases"]), true);
    assert.equal(isCacheableQueryKey(["insurance", "policies"]), true);
    assert.equal(isCacheableQueryKey(["insurance", "payouts"]), true);
    assert.equal(isCacheableQueryKey(["insurance", "case-summary", "id-1"]), true);
  });

  it("excludes medical case details and diagnosis notes from IndexedDB caching", () => {
    assert.equal(isCacheableQueryKey(["insurance", "case", "case-123"]), false);
    assert.equal(isCacheableQueryKey(["insurance", "case-nodes", "case-123"]), false);
    assert.equal(isCacheableQueryKey(["insurance", "case-expenses", "case-123"]), false);
    assert.equal(isCacheableQueryKey(["insurance", "payout-detail", "p-1"]), false);
    assert.equal(isCacheableQueryKey(["insurance"]), false);
  });

  it("excludes all secret, reveal, auth, search, and document endpoints", () => {
    assert.equal(isCacheableQueryKey(["cards", "stored-details", "c-1"]), false);
    assert.equal(isCacheableQueryKey(["accounts", "reveal", "a-1"]), false);
    assert.equal(isCacheableQueryKey(["cards", "cvc"]), false);
    assert.equal(isCacheableQueryKey(["assets", { secret: true }]), false);
    assert.equal(isCacheableQueryKey(["security", "devices"]), false);
    assert.equal(isCacheableQueryKey(["documents", "asset", "a-1"]), false);
    assert.equal(isCacheableQueryKey(["global-search", "카드"]), false);
  });
});
