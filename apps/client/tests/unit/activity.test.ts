import assert from "node:assert/strict";
import { test } from "node:test";
import { activityTitle } from "../../src/shared/activity.ts";

const title = (entity_type: string, action: string, target_name?: string | null, related = 0) =>
  activityTitle({ entity_type, action, target_name, related_count: related }, "2026-12");

test("activity reads as what happened to which record", () => {
  assert.equal(title("asset_month", "update", "2026년 11월 자산"), "11월 자산 금액 입력");
  assert.equal(title("asset_month", "confirm", "2025년 12월 자산"), "2025년 12월 자산 마감");
  assert.equal(
    title("expense_plan_check", "create", "2026년 12월 관리비"),
    "12월 관리비 납부 체크",
  );
  assert.equal(title("cash_record", "create", "2026년 12월 급여"), "12월 급여 기록");
  assert.equal(title("consumable_replacement", "create", "정수기 필터"), "정수기 필터 교체");
  assert.equal(title("insurance_claim", "update", "합성 사건"), "합성 사건 청구 상태 변경");
  assert.equal(title("document", "complete", "영수증.pdf"), "영수증.pdf 첨부");
  assert.equal(title("card", "update", "생활비 카드"), "생활비 카드 수정");
});

test("records saved together share one line", () => {
  assert.equal(
    title("expense_plan_check", "create", "2026년 12월 관리비", 3),
    "12월 관리비 외 3건 납부 체크",
  );
});

test("a year is only dropped from a month of the current year", () => {
  assert.equal(title("asset", "create", "2026년 적금"), "2026년 적금 등록");
});

test("a missing name or an unknown code never reaches the screen", () => {
  assert.equal(title("asset_month", "confirm"), "월말 금액 마감");
  assert.equal(title("new_kind", "reviewed_by_system", null), "기록 변경");
  assert.equal(title("card", "card.update", "생활비 카드"), "생활비 카드 수정");
});
