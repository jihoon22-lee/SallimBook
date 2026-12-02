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

export function formatKrwCompact(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined || value === "") return "0원";
  const n = parseKrwBigInt(value);
  const sign = n < 0n ? "-" : "";
  const abs = n < 0n ? -n : n;
  if (abs >= 100_000_000n) {
    const eok = Number(abs / 1_000_000n) / 100;
    const formatted = Number.isInteger(eok) ? eok.toString() : eok.toFixed(2).replace(/\.?0+$/, "");
    return `${sign}${formatted}억`;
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

export function formatMonthKo(month: string): string {
  const [y, m] = month.split("-");
  if (!y || !m) return month;
  return `${y}년 ${Number(m)}월`;
}

export function formatDateKo(dateStr: string | null | undefined): string {
  if (!dateStr) return "—";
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

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
