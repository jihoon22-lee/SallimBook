import assert from "node:assert/strict";
import { test } from "node:test";
import { boundaries, vector } from "../fixtures.mjs";
import { parseKrwBigInt } from "../../src/shared/format.ts";
import { allPages } from "../../src/shared/pages.ts";
import { ownedKrw, heldInMonth, activeTerms, planAnchor } from "../../src/shared/household.ts";

test("cursor boundaries and incomplete reads", async () => {
  for (const count of [0, 1, 100, 101, 200, 201, 401]) {
    const result = await allPages(async (cursor) => {
      const start = Number(cursor ?? 0);
      return {
        items: Array.from({ length: Math.min(100, count - start) }, (_, i) => i + start),
        next_cursor: start + 100 < count ? String(start + 100) : null,
      };
    });
    assert.equal(result.items.length, count);
    assert.equal(new Set(result.items).size, count);
    assert.equal(result.next_cursor, null);
  }
  await assert.rejects(() => allPages(async () => ({ items: [], next_cursor: "a" })));
  await assert.rejects(() =>
    allPages(async (cursor) => ({
      revision_id: "same",
      version: cursor ? 2 : 1,
      values: [1],
      next_cursor: cursor ? null : "2",
    })),
  );
});

test("T-03 applies shares exactly once and rounds half up for arbitrarily large integer amounts", () => {
  const { inputs, expected } = vector("T-03");
  assert.equal(
    ownedKrw(inputs.valuation_krw, inputs.amount_basis, inputs.household_share).toString(),
    expected.owned_amount_krw,
  );
  for (const row of boundaries.household_share_rounding) {
    assert.equal(ownedKrw(row.amount_krw, row.basis, row.share).toString(), row.owned_krw);
  }
  assert.equal(ownedKrw("600000000", "owned", "0.5"), 600000000n);
  assert.equal(ownedKrw("1", "whole", "0.5"), 1n);
  assert.equal(
    ownedKrw("99999999999999999999", "whole", "0.333333333333333333"),
    33333333333333333300n,
  );
  assert.equal(ownedKrw("0", "whole", "1"), 0n);
});

test("the same canonical KRW strings survive the API and the client beyond safe integers", () => {
  for (const row of boundaries.exact_money) {
    assert.equal(parseKrwBigInt(row.value_krw).toString(), row.canonical_krw);
  }
});

test("closing worksheet tracks months held and plans have an exclusive end", () => {
  assert.equal(heldInMonth({ started_on: "2025-01-01", ended_on: "2025-02-15" }, "2025-02"), true);
  assert.equal(heldInMonth({ started_on: "2025-03-01", ended_on: null }, "2025-02"), false);
  const terms = [
    { effective_from: "2025-01-01", effective_until: "2025-02-01" },
    { effective_from: "2025-02-01", effective_until: null },
  ];
  assert.equal(activeTerms(terms, "2024-12-31"), undefined);
  assert.equal(activeTerms(terms, "2025-01-31"), terms[0]);
  assert.equal(activeTerms(terms, "2025-02-01"), terms[1]);
});

test("scheduled anchors survive amount edits and valid annual month changes", () => {
  const scheduled = { tracking_mode: "scheduled", anchor_date: "2024-01-31", frequency: "monthly" };
  assert.equal(planAnchor(scheduled, "monthly", 2, "2025-01-01", 31), "2024-01-31");
  assert.equal(
    planAnchor({ ...scheduled, frequency: "annual" }, "annual", 1, "2025-01-01", 31),
    "2024-01-31",
  );
  assert.equal(planAnchor(scheduled, "annual", 2, "2025-01-01", 31), "2024-02-29");
  assert.equal(planAnchor(scheduled, "days", 1, "2025-01-01", 0), "2025-01-01");
  assert.equal(
    planAnchor(
      { ...scheduled, tracking_mode: "plan_only", frequency: "days" },
      "monthly",
      2,
      "2025-01-01",
      31,
    ),
    null,
  );
});
