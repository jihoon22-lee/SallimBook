import type { components } from "@sallimbook/api-client";
import { activeTerms } from "../../shared/household";
import { FREQUENCY_KO } from "./moneyLabels";

type Plan = components["schemas"]["PlanResponse"];
export type PlanTerms = components["schemas"]["PlanVersionResponse"];

/** The terms of a running plan today, or its first terms when it has not started. */
export function planNow(plan: Plan, today: string) {
  if (plan.ended_on && plan.ended_on <= today) return null;
  const current = activeTerms(plan.versions, today);
  const future = plan.versions.find((terms) => terms.effective_from > today);
  const terms = current ?? future;
  return terms ? { plan, terms, future, pending: !current } : null;
}

type Schedule = Pick<
  PlanTerms,
  "frequency" | "interval_count" | "annual_month" | "due_day" | "anchor_date"
>;

/** Month and day a plan is paid on. A plan without its own day follows its first date. */
function dueOn(terms: Schedule) {
  const [, month, day] = (terms.anchor_date ?? "").split("-").map(Number);
  return {
    month: terms.frequency === "annual" ? (terms.annual_month ?? month) : undefined,
    day: terms.due_day ?? day,
  };
}

/** "매월 25일", "매년 3월 10일", "90일마다" */
export function planCadence(terms: Schedule): string {
  if (terms.frequency === "days") return `${terms.interval_count}일마다`;
  const { month, day } = dueOn(terms);
  const every =
    terms.interval_count > 1
      ? `${terms.interval_count}${terms.frequency === "annual" ? "년" : "개월"}마다`
      : FREQUENCY_KO[terms.frequency];
  return [every, month && `${month}월`, day && `${day}일`].filter(Boolean).join(" ");
}

/** Order inside a list: monthly plans by day, yearly ones by date, then every few days. */
export function planOrder(terms: Schedule): number {
  if (terms.frequency === "days") return 10_000 + terms.interval_count;
  const { month, day = 40 } = dueOn(terms);
  return terms.frequency === "annual" ? (month ?? 13) * 100 + day : day;
}
