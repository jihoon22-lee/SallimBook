import assert from "node:assert/strict";
import { test } from "node:test";
import { boundaries } from "../fixtures.mjs";
import {
  byGroup,
  commonBasisMonth,
  endedNotice,
  formatPercentSigned,
  formatShare,
  holdingGroup,
  holdingTotals,
  holdingsNote,
  returnPercent,
} from "../../src/features/assets/holdings.ts";
import type { Holding } from "../../src/shared/overviewQuery.ts";

const row = (fields: Partial<Holding>) =>
  ({ kind: "asset", category: "financial", owned_amount_krw: null, ...fields }) as Holding;

test("the group comes from the server and an older saved list falls back to its category", () => {
  assert.equal(holdingGroup(row({ display_group: "investment" })), "investment");
  assert.equal(holdingGroup(row({})), "cash");
  assert.equal(holdingGroup(row({ category: "deposit" })), "deposit");
  assert.equal(holdingGroup(row({ kind: "liability", category: "loan" })), "loan");
  assert.deepEqual(
    byGroup(
      [row({ kind: "liability", category: "loan" }), row({}), row({ category: "real_estate" })],
      holdingGroup,
    ).map((group) => [group.label, group.rows.length]),
    [
      ["입출금", 1],
      ["부동산", 1],
      ["대출", 1],
    ],
  );
});

test("totals add our share once, keep loans apart and leave a missing amount out", () => {
  assert.deepEqual(
    holdingTotals([
      row({ owned_amount_krw: "90071992547409931" }),
      row({ owned_amount_krw: "7" }),
      row({ owned_amount_krw: null }),
      row({ kind: "liability", owned_amount_krw: "38" }),
    ]),
    { assets: 90071992547409938n, liabilities: 38n, net: 90071992547409900n },
  );
});

test("return over money put in matches the server for every shared case", () => {
  for (const { value_krw, put_in_krw, percent } of boundaries.investment_return)
    assert.equal(
      returnPercent(BigInt(value_krw), BigInt(put_in_krw)),
      percent,
      `${value_krw} / ${put_in_krw}`,
    );
  assert.equal(formatPercentSigned("14.6"), "+14.6%");
  assert.equal(formatPercentSigned("-1.4"), "−1.4%");
  assert.equal(formatPercentSigned("0.0"), "0.0%");
});

test("the note names the month most amounts are from", () => {
  const rows = [
    row({ basis_month: "2026-11" }),
    row({ basis_month: "2026-12" }),
    row({ basis_month: "2026-11" }),
    row({ basis_month: null }),
  ];
  assert.equal(commonBasisMonth(rows), "2026-11");
  assert.equal(holdingsNote(rows, "2026-12"), "4개, 11월 금액 기준");
  assert.equal(holdingsNote([row({ basis_month: null })], "2026-12"), "1개");
  assert.equal(formatShare("0.5"), "50%");
  assert.equal(formatShare("0.3333"), "33.33%");
});

test("ending an item on a month's last day says when it leaves the list", () => {
  assert.equal(
    endedNotice("보유를 종료했어요", "2026-12-31"),
    "보유를 종료했어요. 이 달 마지막 날까지는 합계에 들어가고, 목록에서는 내일 빠져요.",
  );
  assert.equal(
    endedNotice("보유를 종료했어요", "2026-12-15"),
    "보유를 종료했어요. 지난 금액은 남아 있어요.",
  );
});
