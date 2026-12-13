import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addDaysIso,
  addKrw,
  formatActivityLabel,
  formatBytes,
  formatCardPan,
  formatDateKo,
  formatKrw,
  formatKrwCompact,
  formatKrwInputDisplay,
  formatKrwSigned,
  formatMaskedCardPan,
  formatMonthKo,
  parseKrwBigInt,
  sanitizeKrwInput,
  shiftMonth,
} from "../../src/shared/format.ts";

describe("KRW BigInt parsing and formatting", () => {
  it("parses integer strings and large BigInts without precision loss", () => {
    assert.equal(parseKrwBigInt("9007199254740993"), 9007199254740993n);
    assert.equal(parseKrwBigInt("-1,250,000"), -1250000n);
    assert.equal(parseKrwBigInt(null), 0n);
    assert.equal(parseKrwBigInt(""), 0n);
    assert.equal(parseKrwBigInt("12.34"), 0n);
  });

  it("sums KRW strings accurately beyond Number.MAX_SAFE_INTEGER", () => {
    assert.equal(addKrw(["9007199254740993", "7", "-10"]), "9007199254740990");
    assert.equal(addKrw([null, undefined, "50000", "25000"]), "75000");
  });

  it("formats KRW amounts and distinguishes null from 0", () => {
    assert.equal(formatKrw(null), "미입력");
    assert.equal(formatKrw(""), "미입력");
    assert.equal(formatKrw("0"), "0원");
    assert.equal(formatKrw("180000000"), "180,000,000원");
    assert.equal(formatKrw("-45000"), "-45,000원");
  });

  it("formats signed KRW deltas", () => {
    assert.equal(formatKrwSigned(null), "—");
    assert.equal(formatKrwSigned("0"), "0원");
    assert.equal(formatKrwSigned("2500000"), "+2,500,000원");
    assert.equal(formatKrwSigned("-500000"), "-500,000원");
  });

  it("formats compact KRW using pure BigInt math with comma grouping", () => {
    assert.equal(formatKrwCompact("0"), "0원");
    assert.equal(formatKrwCompact("9500"), "9,500원");
    assert.equal(formatKrwCompact("350000"), "35만");
    assert.equal(formatKrwCompact("100000000"), "1억");
    assert.equal(formatKrwCompact("185000000"), "1.85억");
    assert.equal(formatKrwCompact("180000000"), "1.8억");
    assert.equal(formatKrwCompact("-123456789012"), "-1,234.56억");
    assert.equal(formatKrwCompact("1000000000000"), "10,000억");
  });

  it("sanitizes and formats KRW numeric input", () => {
    assert.equal(sanitizeKrwInput(" 00,123,400원 "), "123400");
    assert.equal(sanitizeKrwInput("000"), "0");
    assert.equal(sanitizeKrwInput("-50,000", false), "50000");
    assert.equal(sanitizeKrwInput("-50,000", true), "-50000");
    assert.equal(formatKrwInputDisplay("1250000"), "1,250,000");
    assert.equal(formatKrwInputDisplay("-5000"), "-5,000");
  });
});

describe("Card PAN and date/timezone formatting", () => {
  it("formats 4-digit card groups and masks consistently", () => {
    assert.equal(formatCardPan("1234567890123456"), "1234 5678 9012 3456");
    assert.equal(formatMaskedCardPan(null, "4321"), "•••• •••• •••• 4321");
    assert.equal(formatMaskedCardPan("****-****-****-9876", null), "•••• •••• •••• 9876");
    assert.equal(formatMaskedCardPan(null, null), "카드번호 미등록");
  });

  it("converts UTC ISO timestamps to Asia/Seoul calendar date across midnight", () => {
    // 2026-12-13T16:00:00Z == 2026-12-14 01:00:00 KST
    assert.equal(formatDateKo("2026-12-13T16:00:00Z"), "2026.12.14");
    // 2026-12-13T14:59:59Z == 2026-12-13 23:59:59 KST
    assert.equal(formatDateKo("2026-12-13T14:59:59Z"), "2026.12.13");
    // Plain YYYY-MM-DD stays untouched
    assert.equal(formatDateKo("2026-03-05"), "2026.03.05");
    assert.equal(formatDateKo(null), "—");
  });

  it("shifts months and adds ISO days accurately across year boundaries", () => {
    assert.equal(shiftMonth("2026-01", -1), "2025-12");
    assert.equal(shiftMonth("2026-12", 1), "2027-01");
    assert.equal(addDaysIso("2026-12-31", 1), "2027-01-01");
    assert.equal(addDaysIso("2024-02-28", 1), "2024-02-29");
    assert.equal(formatMonthKo("2026-04"), "2026년 4월");
  });

  it("formats activity labels and byte sizes", () => {
    assert.equal(formatActivityLabel("asset_month", "confirm"), "월별 자산 마감");
    assert.equal(formatActivityLabel("card", "update", "생활비 카드"), "생활비 카드 수정");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(2048), "2.0 KB");
    assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
  });
});
