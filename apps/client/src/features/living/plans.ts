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

/** "매월 25일", "매년 3월 10일", "90일마다" */
export function planCadence(terms: PlanTerms): string {
  if (terms.frequency === "days") return `${terms.interval_count}일마다`;
  const every =
    terms.interval_count > 1
      ? `${terms.interval_count}${terms.frequency === "annual" ? "년" : "개월"}마다`
      : FREQUENCY_KO[terms.frequency];
  return [
    every,
    terms.annual_month && `${terms.annual_month}월`,
    terms.due_day && `${terms.due_day}일`,
  ]
    .filter(Boolean)
    .join(" ");
}
