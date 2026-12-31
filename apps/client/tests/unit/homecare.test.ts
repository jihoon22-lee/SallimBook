import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cadenceKo,
  dueGroups,
  linkHost,
  purchaseLink,
  quantityToBuy,
  shortBy,
  stockNote,
  usedIn,
  type PurchaseNeed,
  type Replacement,
} from "../../src/features/homecare/homecare.ts";

const TODAY = "2026-12-15";
const due = (consumable_name: string, next_check_on: string | null, more = {}) =>
  ({
    consumable_name,
    next_check_on,
    quantity_per_replacement: 1,
    stock_quantity: 1,
    ...more,
  }) as Replacement;
const need = (additional_quantity: number, open_order_count: number, consumable = {}) =>
  ({
    additional_quantity,
    open_order_count,
    consumable: { stock_quantity: 5, low_stock_threshold: 1, low_stock: false, ...consumable },
  }) as PurchaseNeed;

test("replacements come by date, and only those within a week are urgent", () => {
  const groups = dueGroups(
    [
      due("여드레 뒤", "2026-12-23"),
      due("날짜 없음", null),
      due("오늘", "2026-12-15"),
      due("이레 뒤", "2026-12-22"),
      due("지남", "2026-11-01"),
      due("내일", "2026-12-16"),
    ],
    TODAY,
  );
  assert.deepEqual(
    groups.map(({ urgent, rows }) => [urgent, rows.map(({ item }) => item.consumable_name)]),
    [
      [true, ["지남", "오늘"]],
      [true, ["내일", "이레 뒤"]],
      [false, ["여드레 뒤"]],
      [false, ["날짜 없음"]],
    ],
  );
  assert.deepEqual(
    groups.map(({ rows }) => rows[0]?.daysLeft),
    [-44, 1, 8, null],
  );
});

test("groups without a replacement are left out, and the same day goes by name", () => {
  const groups = dueGroups([due("필터", "2026-12-20"), due("먼지봉투", "2026-12-20")], TODAY);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0]?.rows.map(({ item }) => item.consumable_name),
    ["먼지봉투", "필터"],
  );
  assert.deepEqual(dueGroups([], TODAY), []);
});

test("a cadence reads as people say it", () => {
  assert.equal(cadenceKo({ interval_unit: "months", interval_count: 3 }), "3개월마다");
  assert.equal(cadenceKo({ interval_unit: "months", interval_count: 12 }), "1년마다");
  assert.equal(cadenceKo({ interval_unit: "months", interval_count: 18 }), "18개월마다");
  assert.equal(cadenceKo({ interval_unit: "days", interval_count: 60 }), "60일마다");
  assert.equal(cadenceKo({ interval_unit: "manual", interval_count: null }), "정한 주기 없음");
});

test("what is missing depends on how many are used at once", () => {
  const pads = due("물걸레 패드", TODAY, { quantity_per_replacement: 2, stock_quantity: 1 });
  assert.equal(shortBy(pads), 1);
  assert.equal(shortBy(pads, 1), 0);
  assert.equal(shortBy(pads, 5), 4);
});

test("enough is bought for the coming replacements, or to rise above the chosen level", () => {
  assert.equal(quantityToBuy(need(3, 0)), 3);
  assert.equal(quantityToBuy(need(0, 0)), 0);
  const low = { stock_quantity: 1, low_stock_threshold: 2, low_stock: true };
  assert.equal(quantityToBuy(need(0, 0, low)), 2);
  // One is already on its way.
  assert.equal(quantityToBuy(need(0, 1, low)), 0);
  assert.equal(
    quantityToBuy(need(0, 0, { stock_quantity: 0, low_stock_threshold: 0, low_stock: true })),
    1,
  );
});

test("stock is only remarked on when it runs low", () => {
  assert.equal(stockNote({ stock_quantity: 0, low_stock: true }), "재고 없음");
  assert.equal(stockNote({ stock_quantity: 1, low_stock: true }), "조금 남음");
  assert.equal(stockNote({ stock_quantity: 9, low_stock: false }), undefined);
});

test("a few places are named and the rest counted", () => {
  assert.equal(usedIn([]), undefined);
  assert.equal(usedIn(["정수기"]), "정수기");
  assert.equal(usedIn(["정수기", "세탁기"]), "정수기, 세탁기");
  assert.equal(usedIn(["정수기", "세탁기", "가습기", "청소기"]), "정수기, 세탁기 외 2곳");
});

test("a shop address is found in whatever was pasted", () => {
  assert.equal(purchaseLink("  "), null);
  assert.equal(purchaseLink("https://shop.example/p/1"), "https://shop.example/p/1");
  assert.equal(
    purchaseLink("[합성몰] 정수기 필터 https://shop.example/p/1?a=2 지금 확인하세요"),
    "https://shop.example/p/1?a=2",
  );
  assert.equal(purchaseLink("http://shop.example/p/1"), "https://shop.example/p/1");
  assert.equal(purchaseLink("shop.example/p/1"), "https://shop.example/p/1");
  assert.equal(purchaseLink("동네 마트에서"), undefined);
  assert.equal(linkHost("https://www.shop.example/p/1"), "shop.example");
  assert.equal(linkHost("주소 아님"), "주소 아님");
});
