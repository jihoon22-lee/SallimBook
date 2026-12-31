import type { Holding } from "../../shared/overviewQuery";
import { formatMonthShortKo, lastDayOfMonth, parseKrwBigInt } from "../../shared/format";

/** Order and names of the groups in every asset list. */
export const HOLDING_GROUPS = [
  { id: "cash", label: "입출금" },
  { id: "investment", label: "투자·연금" },
  { id: "savings", label: "예·적금" },
  { id: "real_estate", label: "부동산" },
  { id: "deposit", label: "보증금" },
  { id: "other", label: "기타" },
  { id: "loan", label: "대출" },
] as const;

export type HoldingGroup = (typeof HOLDING_GROUPS)[number]["id"];

/** The server names the group. A list saved by an earlier version only has the category. */
export function holdingGroup(
  item: Pick<Holding, "kind" | "category" | "display_group">,
): HoldingGroup {
  if (item.display_group) return item.display_group;
  if (item.kind === "liability" || item.category === "loan") return "loan";
  return item.category === "financial" ? "cash" : item.category;
}

export function byGroup<T>(rows: readonly T[], groupOf: (row: T) => HoldingGroup) {
  return HOLDING_GROUPS.map((group) => ({
    ...group,
    rows: rows.filter((row) => groupOf(row) === group.id),
  })).filter((group) => group.rows.length > 0);
}

/** Our share of each amount: an account and its asset are one row, so nothing counts twice. */
export function holdingTotals(items: ReadonlyArray<Pick<Holding, "kind" | "owned_amount_krw">>) {
  let assets = 0n;
  let liabilities = 0n;
  for (const item of items) {
    const amount = parseKrwBigInt(item.owned_amount_krw);
    if (item.kind === "liability") liabilities += amount;
    else assets += amount;
  }
  return { assets, liabilities, net: assets - liabilities };
}

/** The month most amounts are from, newer first on a tie. */
export function commonBasisMonth(
  items: ReadonlyArray<Pick<Holding, "basis_month">>,
): string | null {
  const counts = new Map<string, number>();
  for (const { basis_month: month } of items)
    if (month) counts.set(month, (counts.get(month) ?? 0) + 1);
  const [first] = [...counts].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]));
  return first?.[0] ?? null;
}

/** Gain over money put in with one decimal, half up: the server's rule for part of a list. */
export function returnPercent(value: bigint, putIn: bigint): string | null {
  if (putIn <= 0n) return null;
  const gain = value - putIn;
  const size = gain < 0n ? -gain : gain;
  const tenths = (size * 2000n + putIn) / (putIn * 2n);
  return `${gain < 0n && tenths > 0n ? "-" : ""}${tenths / 10n}.${tenths % 10n}`;
}

/** "+14.6%", "−1.4%", "0.0%" */
export function formatPercentSigned(percent: string): string {
  if (percent.startsWith("-")) return `−${percent.slice(1)}%`;
  return /^0(\.0+)?$/.test(percent) ? `${percent}%` : `+${percent}%`;
}

/** "0.5" → "50%". Shares carry at most a few decimals. */
export function formatShare(share: string): string {
  return `${Number((Number(share) * 100).toFixed(4))}%`;
}

/** What ending an item did. One held through a month's last day still counts for that month. */
export function endedNotice(what: string, endedOn: string): string {
  return endedOn === lastDayOfMonth(endedOn.slice(0, 7))
    ? `${what}. 이 달 마지막 날까지는 합계에 들어가고, 목록에서는 내일 빠져요.`
    : `${what}. 지난 금액은 남아 있어요.`;
}

/** "17개, 11월 금액 기준" */
export function holdingsNote(items: readonly Holding[], current: string): string {
  const basis = commonBasisMonth(items);
  return basis
    ? `${items.length}개, ${formatMonthShortKo(basis, current)} 금액 기준`
    : `${items.length}개`;
}
