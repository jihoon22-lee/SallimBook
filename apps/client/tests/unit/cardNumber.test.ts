import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cardTail,
  expiryDigits,
  formatExpiry,
  readCardNumber,
} from "../../src/features/living/cardNumber.ts";

type Card = Parameters<typeof cardTail>[0];

/** What the field holds after each key press, as a person types it. */
const typed = (keys: string) =>
  [...keys].reduce((digits, key) => expiryDigits(formatExpiry(digits) + key), "");

test("the date on a card can be typed with or without the slash and the zero", () => {
  assert.equal(formatExpiry(typed("1229")), "12/29");
  assert.equal(formatExpiry(typed("12/29")), "12/29");
  assert.equal(formatExpiry(typed("9/29")), "09/29");
  assert.equal(formatExpiry(typed("929")), "09/29");
  assert.equal(formatExpiry(typed("1/29")), "01/29");
  assert.equal(formatExpiry(typed("122999")), "12/29");
  // Deleting goes back one character at a time.
  assert.equal(formatExpiry(expiryDigits("12/2")), "12/2");
  assert.equal(formatExpiry(expiryDigits("12/")), "12");
});

test("a typed card number becomes what the server stores", () => {
  assert.deepEqual(readCardNumber({ pan: "4000000000000002", expiry: "0931", cvc: "" }), {
    pan: "4000000000000002",
    expiry_month: 9,
    expiry_year: 2031,
    cvc: null,
  });
  const valid = { pan: "4000000000000002", expiry: "0931", cvc: "123" };
  assert.throws(() => readCardNumber({ ...valid, pan: "400000000000" }), /13~19자리/);
  assert.throws(() => readCardNumber({ ...valid, expiry: "1331" }), /유효기간/);
  assert.throws(() => readCardNumber({ ...valid, expiry: "093" }), /유효기간/);
  assert.throws(() => readCardNumber({ ...valid, cvc: "12" }), /3~4자리/);
});

test("a list row shows the last four digits only when all four are known", () => {
  assert.equal(cardTail({ last_four: "0002", masked_number: null } as Card), "0002");
  assert.equal(cardTail({ last_four: null, masked_number: "4000-****-****-0002" } as Card), "0002");
  assert.equal(cardTail({ last_four: null, masked_number: null } as Card), null);
  assert.equal(cardTail({ last_four: "02", masked_number: null } as Card), null);
});
