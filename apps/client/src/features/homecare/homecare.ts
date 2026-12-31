import type { components } from "@sallimbook/api-client";
import { daysBetween, formatDayKo, formatDaysLeftKo } from "../../shared/format";

/** One consumable of one appliance, with when it is next due and what is left of it. */
export type Replacement = components["schemas"]["HomecareStatusItem"];
export type Appliance = components["schemas"]["ApplianceResponse"];
export type Consumable = components["schemas"]["ConsumableResponse"];
export type Order = components["schemas"]["ConsumableOrderResponse"];
export type PurchaseNeed = components["schemas"]["PurchasePlanItem"];
export type IntervalUnit = Replacement["interval_unit"];

/** What the page is adding, with what it belongs to when that is already known. */
export type Adding =
  | { kind: "link"; applianceId?: string; consumableId?: string }
  | { kind: "consumable" }
  | { kind: "order"; consumableId?: string }
  | { kind: "appliance" };

/** From here on a replacement gets its own button. */
const SOON_DAYS = 7;

export const byName = <T extends { name: string }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name, "ko"));

/** "3개월마다", "1년마다", "60일마다" */
export function cadenceKo(link: {
  interval_unit: IntervalUnit;
  interval_count?: number | null;
}): string {
  const { interval_unit: unit, interval_count: count } = link;
  if (unit === "manual" || !count) return "정한 주기 없음";
  if (unit === "days") return `${count}일마다`;
  return count % 12 === 0 ? `${count / 12}년마다` : `${count}개월마다`;
}

/** Overdue first, then this week, then the rest by date. Urgent groups offer a button per row. */
export function dueGroups(items: Replacement[], today: string) {
  const rows = items
    .map((item) => ({
      item,
      daysLeft: item.next_check_on === null ? null : daysBetween(today, item.next_check_on),
    }))
    .sort(
      (a, b) =>
        (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) ||
        a.item.consumable_name.localeCompare(b.item.consumable_name, "ko"),
    );
  const from = (low: number, high: number) =>
    rows.filter(({ daysLeft }) => daysLeft !== null && daysLeft >= low && daysLeft <= high);
  return [
    { label: "지금 바꿀 때", urgent: true, rows: from(-Infinity, 0) },
    { label: `${SOON_DAYS}일 안에`, urgent: true, rows: from(1, SOON_DAYS) },
    { label: "나중에", urgent: false, rows: from(SOON_DAYS + 1, Infinity) },
    {
      label: "날짜를 정하지 않음",
      urgent: false,
      rows: rows.filter(({ daysLeft }) => daysLeft === null),
    },
  ].filter((group) => group.rows.length > 0);
}

/** How many are missing to use `quantity` at once. */
export function shortBy(item: Replacement, quantity = item.quantity_per_replacement): number {
  return Math.max(0, quantity - item.stock_quantity);
}

/**
 * What still has to be bought: replacements due in the window that neither the stock nor an open
 * purchase covers, or enough to rise above the level the household set.
 */
export function quantityToBuy(need: PurchaseNeed): number {
  if (need.additional_quantity > 0) return need.additional_quantity;
  const { low_stock: low, low_stock_threshold: level, stock_quantity: stock } = need.consumable;
  return low && need.open_order_count === 0 ? Math.max(1, level + 1 - stock) : 0;
}

export const counted = (quantity: number, unit: string): string =>
  `${quantity.toLocaleString("ko-KR")}${unit}`;

/** Said only when it matters. */
export function stockNote(item: {
  stock_quantity: number;
  low_stock: boolean;
}): string | undefined {
  if (item.stock_quantity === 0) return "재고 없음";
  return item.low_stock ? "조금 남음" : undefined;
}

export function dueNote(nextCheckOn: string | null, today: string): string {
  if (nextCheckOn === null) return "날짜를 정하지 않음";
  return `${formatDayKo(nextCheckOn, today)}, ${formatDaysLeftKo(daysBetween(today, nextCheckOn))}`;
}

/** "정수기, 로봇청소기 외 1곳" */
export function usedIn(names: string[]): string | undefined {
  if (names.length === 0) return undefined;
  const shown = names.slice(0, 2).join(", ");
  return names.length > 2 ? `${shown} 외 ${names.length - 2}곳` : shown;
}

/**
 * The address in what was pasted. Shops share a link inside a sentence, and people leave out the
 * "https://". Undefined when there is text but no address in it.
 */
export function purchaseLink(text: string): string | null | undefined {
  const typed = text.trim();
  if (typed === "") return null;
  const found =
    /https?:\/\/\S+/i.exec(typed)?.[0] ??
    (/^[^\s/.]+(\.[^\s/.]+)+(\/\S*)?$/.test(typed) ? `https://${typed}` : undefined);
  return found?.replace(/^http:/i, "https:");
}

/** "coupang.com" */
export function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^(www|m)\./, "");
  } catch {
    return url;
  }
}
