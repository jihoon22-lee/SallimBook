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

export function formatMonthKo(month: string): string {
  const [y, m] = month.split("-");
  if (!y || !m) return month;
  return `${y}년 ${Number(m)}월`;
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

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const ENTITY_LABEL_KO: Record<string, string> = {
  asset: "자산",
  financial_account: "계좌",
  asset_month: "월별 자산",
  card: "카드",
  recurring_rule: "지출 계획",
  expense_plan_check: "납부 체크",
  obligation: "예정 지출",
  fixed_settlement: "납부 정산",
  cash_record: "수입·지출",
  expected_income: "예상 수입",
  bonus_award: "상여금",
  income_conversion: "수입 반영",
  insurance_policy: "보험 계약",
  insurance_coverage: "보험 담보",
  policy_premium_link: "보험료 연결",
  insurance_case: "보험 사건",
  medical_node: "진료 기록",
  medical_expense: "의료비",
  medical_refund: "의료비 환급",
  insurance_claim: "보험 청구",
  insurance_payout: "보험금 수령",
  insurance_return: "보험금 반환",
  payout_allocation: "지급 배분",
  appliance: "가전",
  consumable: "소모품",
  appliance_consumable: "소모품 연결",
  stock_movement: "재고 변동",
  consumable_replacement: "소모품 교체",
  consumable_order: "소모품 주문",
  household_person: "가족 구성원",
  document: "첨부 문서",
  document_link: "문서 연결",
};

export const ACTION_LABEL_KO: Record<string, string> = {
  create: "등록",
  update: "수정",
  delete: "삭제",
  archive: "보관",
  confirm: "마감",
  reopen: "재개방",
  sync_scope: "범위 동기화",
  correct: "정정",
  void: "취소",
  revoke: "해제",
  receive: "입고",
  cancel: "취소",
  submit: "주문",
  replace: "교체",
};

export function formatActivityLabel(
  entityType: string,
  action: string,
  targetName?: string | null,
): string {
  const entityKo = targetName || ENTITY_LABEL_KO[entityType] || entityType;
  const actionKo = ACTION_LABEL_KO[action] || action;
  return `${entityKo} ${actionKo}`;
}
