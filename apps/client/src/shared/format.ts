/** Pure KRW integer-string and Korean date/time formatting helpers. Zero float math on amounts. */

export function parseKrwBigInt(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === "") return 0n;
  if (typeof value === "bigint") return value;
  const cleaned = String(value).replace(/,/g, "").trim();
  if (!/^-?\d+$/.test(cleaned)) return 0n;
  return BigInt(cleaned);
}

export function addKrw(values: Array<string | number | bigint | null | undefined>): string {
  let sum = 0n;
  for (const v of values) sum += parseKrwBigInt(v);
  return sum.toString();
}

export function formatKrw(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined || value === "") return "미입력";
  const n = parseKrwBigInt(value);
  const sign = n < 0n ? "-" : "";
  const abs = (n < 0n ? -n : n).toString();
  const grouped = abs.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${grouped}원`;
}

export function formatKrwSigned(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const n = parseKrwBigInt(value);
  if (n === 0n) return "0원";
  const sign = n > 0n ? "+" : "-";
  const abs = (n < 0n ? -n : n).toString();
  const grouped = abs.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${grouped}원`;
}

/** Grouped digits only, for amount columns that show the unit once or not at all. */
export function formatKrwPlain(
  value: string | number | bigint | null | undefined,
  signed = false,
): string {
  const text = signed ? formatKrwSigned(value) : formatKrw(value);
  return text.endsWith("원") ? text.slice(0, -1).replace("-", "−") : text;
}

/** Large totals in 억/만, truncated to 만: 6억 4,529만. Below 1만 it stays in won. */
export function formatKrwMan(
  value: string | number | bigint | null | undefined,
  signed = false,
): string {
  if (value === null || value === undefined || value === "") return "—";
  const n = parseKrwBigInt(value);
  const abs = n < 0n ? -n : n;
  const sign = n < 0n ? "−" : signed && n > 0n ? "+" : "";
  const group = (v: bigint) => v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (abs < 10_000n) return `${sign}${group(abs)}`;
  const eok = abs / 100_000_000n;
  const man = (abs % 100_000_000n) / 10_000n;
  return (
    sign + [eok > 0n && `${group(eok)}억`, man > 0n && `${group(man)}만`].filter(Boolean).join(" ")
  );
}

/** A large total with its unit: 6억 4,529만 원. The unit never starts a line of its own. */
export function formatKrwManWon(value: string | number | bigint): string {
  const text = formatKrwMan(value);
  return `${text}${/[억만]$/.test(text) ? "\u00a0" : ""}원`;
}

/** Exact amount read in 억 and 만: 216만 6,467원. */
export function formatKrwUnits(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined || value === "") return "미입력";
  const n = parseKrwBigInt(value);
  const abs = n < 0n ? -n : n;
  const rest = abs % 10_000n;
  if (abs < 10_000n || rest === 0n) return formatKrwManWon(n);
  return `${formatKrwMan(n)} ${rest.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}원`;
}

export function formatKrwCompact(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined || value === "") return "0원";
  const n = parseKrwBigInt(value);
  const sign = n < 0n ? "-" : "";
  const abs = n < 0n ? -n : n;
  if (abs >= 100_000_000n) {
    const scaled = abs / 1_000_000n;
    const whole = scaled / 100n;
    const frac = Number(scaled % 100n);
    const wholeGrouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    if (frac === 0) return `${sign}${wholeGrouped}억`;
    const fracStr = String(frac).padStart(2, "0").replace(/0+$/, "");
    return `${sign}${wholeGrouped}.${fracStr}억`;
  }
  if (abs >= 10_000n) {
    const man = abs / 10_000n;
    return `${sign}${man.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}만`;
  }
  return `${sign}${abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}원`;
}

export function sanitizeKrwInput(raw: string, allowNegative = false): string {
  const trimmed = raw.trim();
  const negative = allowNegative && trimmed.startsWith("-");
  const digits = trimmed.replace(/[^\d]/g, "");
  if (!digits) return negative ? "-" : "";
  const normalized = digits.replace(/^0+(?=\d)/, "");
  return `${negative ? "-" : ""}${normalized}`;
}

export function formatKrwInputDisplay(raw: string): string {
  if (!raw || raw === "-") return raw;
  const negative = raw.startsWith("-");
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits) return negative ? "-" : "";
  return `${negative ? "-" : ""}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

export function formatCardPan(pan: string): string {
  const digits = pan.replace(/\D/g, "");
  return digits.replace(/(\d{4})(?=\d)/g, "$1 ").trim();
}

export function formatMaskedCardPan(
  maskedNumber: string | null | undefined,
  lastFour: string | null | undefined,
): string {
  const tail = lastFour?.replace(/\D/g, "").slice(-4) || maskedNumber?.replace(/\D/g, "").slice(-4);
  if (tail && tail.length === 4) {
    return `•••• •••• •••• ${tail}`;
  }
  if (maskedNumber) {
    return maskedNumber.replace(/(.{4})(?=.)/g, "$1 ").trim();
  }
  return "카드번호 미등록";
}

export function currentMonthSeoul(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

export function todaySeoul(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return todaySeoul();
  const next = new Date(Date.UTC(y, m - 1, d + days));
  const ny = String(next.getUTCFullYear()).padStart(4, "0");
  const nm = String(next.getUTCMonth() + 1).padStart(2, "0");
  const nd = String(next.getUTCDate()).padStart(2, "0");
  return `${ny}-${nm}-${nd}`;
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return currentMonthSeoul();
  const total = y * 12 + (m - 1) + delta;
  const nextY = Math.floor(total / 12);
  const nextM = (total % 12) + 1;
  return `${String(nextY).padStart(4, "0")}-${String(nextM).padStart(2, "0")}`;
}

/** "2026-02" → "2026-02-28" */
export function lastDayOfMonth(month: string): string {
  return addDaysIso(`${shiftMonth(month, 1)}-01`, -1);
}

export function formatMonthKo(month: string): string {
  const [y, m] = month.split("-");
  if (!y || !m) return month;
  return `${y}년 ${Number(m)}월`;
}

/** "12월" in the current year, "2025년 12월" otherwise. */
export function formatMonthShortKo(month: string, current = currentMonthSeoul()): string {
  return month.slice(0, 4) === current.slice(0, 4)
    ? `${Number(month.slice(5, 7))}월`
    : formatMonthKo(month);
}

const WEEKDAY_KO = ["일", "월", "화", "수", "목", "금", "토"] as const;

/** Calendar parts of a plain date; no time zone is involved. */
export function dayParts(isoDate: string): { day: number; weekday: string } {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  const weekday = WEEKDAY_KO[new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay()];
  return { day: d ?? 1, weekday: weekday ?? "" };
}

/** "1월 21일", with the year only when it differs from today's. */
export function formatDayKo(isoDate: string, today = todaySeoul()): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-");
  if (!y || !m || !d) return isoDate;
  const short = `${Number(m)}월 ${Number(d)}일`;
  return y === today.slice(0, 4) || Math.abs(daysBetween(today, isoDate)) < 180
    ? short
    : `${y}년 ${short}`;
}

export function daysBetween(fromIso: string, toIso: string): number {
  const day = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000;
  return Math.round(day(toIso) - day(fromIso));
}

/** Distance from today in the words used on status labels. */
export function formatDaysLeftKo(daysLeft: number): string {
  if (daysLeft < 0) return `${-daysLeft}일 지남`;
  return daysLeft === 0 ? "오늘" : `${daysLeft}일 남음`;
}

export function formatDateKo(dateStr: string | null | undefined): string {
  if (!dateStr) return "—";
  if (dateStr.includes("T")) {
    const parsed = new Date(dateStr);
    if (!Number.isNaN(parsed.getTime())) {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(parsed);
      const y = parts.find((p) => p.type === "year")?.value;
      const m = parts.find((p) => p.type === "month")?.value;
      const d = parts.find((p) => p.type === "day")?.value;
      if (y && m && d) return `${y}.${m}.${d}`;
    }
  }
  const clean = dateStr.slice(0, 10);
  const [y, m, d] = clean.split("-");
  if (!y || !m || !d) return dateStr;
  return `${y}.${m}.${d}`;
}

export function formatRelativeKo(iso: string | null | undefined): string {
  if (!iso) return "";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (diffSec < 60) return "방금 전";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}분 전`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}시간 전`;
  if (diffSec < 86_400 * 7) return `${Math.floor(diffSec / 86_400)}일 전`;
  return formatDateKo(iso);
}

const CLOCK_KO = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  hour: "numeric",
  minute: "2-digit",
});

/** "오전 9:12" */
export function formatClockKo(iso: string): string {
  return CLOCK_KO.format(new Date(iso));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
