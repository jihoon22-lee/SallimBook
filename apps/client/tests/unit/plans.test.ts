import assert from "node:assert/strict";
import { test } from "node:test";
import {
  planCadence,
  planNow,
  planOrder,
  type PlanTerms,
} from "../../src/features/living/plans.ts";

const terms = (fields: Partial<PlanTerms>) =>
  ({
    frequency: "monthly",
    interval_count: 1,
    annual_month: null,
    due_day: null,
    anchor_date: null,
    effective_from: "2025-01-01",
    effective_until: null,
    ...fields,
  }) as PlanTerms;

test("a plan says how often and when it is paid", () => {
  assert.equal(planCadence(terms({ due_day: 25 })), "매월 25일");
  assert.equal(planCadence(terms({})), "매월");
  assert.equal(planCadence(terms({ interval_count: 3, due_day: 5 })), "3개월마다 5일");
  assert.equal(planCadence(terms({ frequency: "days", interval_count: 14 })), "14일마다");
  assert.equal(
    planCadence(terms({ frequency: "annual", annual_month: 3, due_day: 10 })),
    "매년 3월 10일",
  );
  // Plans written before the day had its own field follow their first date.
  assert.equal(
    planCadence(terms({ frequency: "annual", anchor_date: "2025-06-16" })),
    "매년 6월 16일",
  );
});

test("a list runs from the start of the month to the yearly payments", () => {
  const order = [
    terms({ frequency: "days", interval_count: 14 }),
    terms({ frequency: "annual", annual_month: 3, due_day: 10 }),
    terms({ due_day: 25 }),
    terms({}),
    terms({ due_day: 5 }),
    terms({ frequency: "annual", annual_month: 1, due_day: 31 }),
  ]
    .sort((a, b) => planOrder(a) - planOrder(b))
    .map(planCadence);
  assert.deepEqual(order, [
    "매월 5일",
    "매월 25일",
    "매월",
    "매년 1월 31일",
    "매년 3월 10일",
    "14일마다",
  ]);
});

test("a plan shows today's terms, its next change, and nothing once it has ended", () => {
  const now = terms({ effective_until: "2026-07-01", due_day: 5 });
  const later = terms({ effective_from: "2026-07-01", due_day: 6 });
  const plan = (versions: PlanTerms[], ended_on: string | null = null) =>
    ({ versions, ended_on }) as Parameters<typeof planNow>[0];

  const running = planNow(plan([now, later]), "2026-06-30");
  assert.equal(running?.terms, now);
  assert.equal(running?.future, later);
  assert.equal(running?.pending, false);
  assert.equal(planNow(plan([now, later]), "2026-07-01")?.terms, later);

  const upcoming = planNow(plan([later]), "2026-06-30");
  assert.equal(upcoming?.terms, later);
  assert.equal(upcoming?.pending, true);

  assert.equal(planNow(plan([now], "2026-06-30"), "2026-06-30"), null);
  assert.notEqual(planNow(plan([now], "2026-06-30"), "2026-06-29"), null);
});
