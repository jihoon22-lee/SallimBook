import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addDaysIso,
  addKrw,
  dayParts,
  daysBetween,
  formatBytes,
  formatCardPan,
  formatClockKo,
  formatDateKo,
  formatDayKo,
  formatDaysLeftKo,
  formatKrw,
  formatKrwCompact,
  formatKrwInputDisplay,
  formatKrwMan,
  formatKrwPlain,
  formatKrwSigned,
  formatKrwManWon,
  formatKrwUnits,
  formatMaskedCardPan,
  formatMonthKo,
  formatMonthShortKo,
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

  it("formats byte sizes", () => {
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(2048), "2.0 KB");
    assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
  });

  it("reads large totals in 억 and 만 without losing the sign or a won", () => {
    assert.equal(formatKrwMan("645293210"), "6억 4,529만");
    assert.equal(formatKrwMan("100000001"), "1억");
    assert.equal(formatKrwMan("-120000"), "−12만");
    assert.equal(formatKrwMan("120000", true), "+12만");
    assert.equal(formatKrwMan("9999"), "9,999");
    assert.equal(formatKrwMan("0", true), "0");
    assert.equal(formatKrwMan(null), "—");
    assert.equal(formatKrwManWon("645293210"), "6억 4,529만\u00a0원");
    assert.equal(formatKrwManWon("-100000000"), "−1억\u00a0원");
    assert.equal(formatKrwManWon("9999"), "9,999원");
    assert.equal(formatKrwManWon("0"), "0원");
    assert.equal(formatKrwUnits("2166467"), "216만 6,467원");
    assert.equal(formatKrwUnits("645290000"), "6억 4,529만\u00a0원");
    assert.equal(formatKrwUnits("-123456"), "−12만 3,456원");
    assert.equal(formatKrwUnits("9999"), "9,999원");
    assert.equal(formatKrwUnits("0"), "0원");
    assert.equal(formatKrwUnits(null), "미입력");
  });

  it("drops the unit from amount columns but keeps a missing amount apart from zero", () => {
    assert.equal(formatKrwPlain("1234567"), "1,234,567");
    assert.equal(formatKrwPlain("-1000"), "−1,000");
    assert.equal(formatKrwPlain("1000", true), "+1,000");
    assert.equal(formatKrwPlain("0", true), "0");
    assert.equal(formatKrwPlain(null), "미입력");
  });

  it("names months and days shortly around the year boundary", () => {
    assert.equal(formatMonthShortKo("2026-12", "2026-12"), "12월");
    assert.equal(formatMonthShortKo("2025-12", "2026-01"), "2025년 12월");
    assert.deepEqual(dayParts("2026-12-31"), { day: 31, weekday: "목" });
    assert.deepEqual(dayParts("2027-01-01"), { day: 1, weekday: "금" });
    assert.equal(daysBetween("2026-12-31", "2027-01-05"), 5);
    assert.equal(formatDayKo("2027-01-05", "2026-12-31"), "1월 5일");
    assert.equal(formatDayKo("2027-09-05", "2026-12-31"), "2027년 9월 5일");
    assert.equal(formatDaysLeftKo(-3), "3일 지남");
    assert.equal(formatDaysLeftKo(0), "오늘");
    assert.equal(formatDaysLeftKo(7), "7일 남음");
    assert.equal(formatClockKo("2026-12-30T23:05:00Z"), "오전 8:05");
  });
});
