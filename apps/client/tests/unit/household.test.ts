import assert from "node:assert/strict";
import { test } from "node:test";
import { boundaries, vector } from "../fixtures.mjs";
import { parseKrwBigInt } from "../../src/shared/format.ts";
import { allPages } from "../../src/shared/pages.ts";
import {
  ownedKrw,
  heldInMonth,
  endedDuringMonth,
  activeTerms,
  planAnchor,
} from "../../src/shared/household.ts";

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

test("a plan paid every few months without a date of its own keeps its months when edited", () => {
  const quarterly = {
    tracking_mode: "plan_only",
    anchor_date: null,
    frequency: "monthly",
    interval_count: 3,
    effective_from: "2026-02-10",
  };
  // Terms edited today begin today: the payments of February, May and August must stay there.
  assert.equal(planAnchor(quarterly, "monthly", 1, "2026-12-31", 25), "2026-02-10");
  assert.equal(
    planAnchor({ ...quarterly, anchor_date: "2025-11-25" }, "monthly", 1, "2026-12-31", 25),
    "2025-11-25",
  );
  // Paid every month, or without a day, there is no month to keep.
  assert.equal(
    planAnchor({ ...quarterly, interval_count: 1 }, "monthly", 1, "2026-12-31", 25),
    null,
  );
  assert.equal(planAnchor(quarterly, "monthly", 1, "2026-12-31", 0), null);
  assert.equal(planAnchor(quarterly, "annual", 3, "2026-12-31", 25), null);
});

test("an item ended on a month's last day still counts for that month, one ended earlier does not", () => {
  assert.equal(endedDuringMonth({ ended_on: "2026-12-30" }, "2026-12"), true);
  assert.equal(endedDuringMonth({ ended_on: "2026-12-31" }, "2026-12"), false);
  assert.equal(endedDuringMonth({ ended_on: "2026-12-31" }, "2027-01"), true);
  assert.equal(endedDuringMonth({ ended_on: null }, "2026-12"), false);
  assert.equal(endedDuringMonth({}, "2026-12"), false);
});
