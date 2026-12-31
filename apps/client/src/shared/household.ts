import { lastDayOfMonth } from "./format";

/** Decimal household shares, positive integer won, HALF_UP. Never convert to a JS number. */
export function ownedKrw(amount: string, basis: "whole" | "owned", share: string): bigint {
  const input = BigInt(amount);
  if (basis === "owned") return input;
  const [whole, fraction = ""] = share.split(".");
  const divisor = 10n ** BigInt(fraction.length);
  const numerator = BigInt((whole ?? "0") + fraction);
  return (input * numerator + divisor / 2n) / divisor;
}

export function heldInMonth(
  asset: { started_on: string; ended_on?: string | null },
  month: string,
) {
  return (
    asset.started_on.slice(0, 7) <= month &&
    (!asset.ended_on || asset.ended_on.slice(0, 7) >= month)
  );
}

/** Ended before the month was over: gone from the household's total at the end of that month. */
export function endedDuringMonth(asset: { ended_on?: string | null }, month: string): boolean {
  return Boolean(asset.ended_on && asset.ended_on < lastDayOfMonth(month));
}

export function activeTerms<T extends { effective_from: string; effective_until?: string | null }>(
  versions: readonly T[],
  asOf: string,
) {
  return versions.find(
    (v) => v.effective_from <= asOf && (!v.effective_until || v.effective_until > asOf),
  );
}

/** Keep a schedule's original phase on edits, including month-end anchors. */
export function planAnchor(
  old: {
    anchor_date?: string | null;
    tracking_mode?: string;
    frequency: string;
    interval_count?: number;
    effective_from?: string;
  },
  frequency: string,
  annualMonth: number,
  start: string,
  dueDay: number,
) {
  if (frequency === "days") return old.frequency === "days" ? (old.anchor_date ?? start) : start;
  // Paid every few months without a date of its own, a plan counts from the day its terms began.
  // New terms begin today, so that day has to be kept for the payments to stay in their months.
  const counted =
    old.anchor_date ?? ((old.interval_count ?? 1) > 1 && dueDay ? old.effective_from : null);
  if (old.tracking_mode !== "scheduled" && (!counted || frequency !== old.frequency)) return null;
  const anchor = counted ?? start;
  const month = frequency === "annual" ? annualMonth : Number(anchor.slice(5, 7));
  if (old.frequency === frequency && Number(anchor.slice(5, 7)) === month) return anchor;
  const year = anchor.slice(0, 4);
  const max = new Date(Date.UTC(Number(year), month, 0)).getUTCDate();
  const day = Math.min(dueDay || Number(anchor.slice(8, 10)), max);
  return [year, String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}
