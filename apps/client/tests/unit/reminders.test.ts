import assert from "node:assert/strict";
import { test } from "node:test";
import { nextMorningKstMillis, reminderItems } from "../../src/platform/reminders.ts";

test("Seoul slot uses local 09:00 through 09:05 without skipping the minute before", () => {
  const start = Date.parse("2028-02-29T00:00:00Z");
  assert.equal(nextMorningKstMillis(0, start - 1), start);
  assert.equal(nextMorningKstMillis(0, start), start + 86400000);
  assert.equal(nextMorningKstMillis(5, start), start + 300000);
  const summary = {
    homecare: { overdue_count: 0, due_soon_count: 0 },
    insurance: { documents_required_count: 0 },
  };
  assert.deepEqual(reminderItems(summary, start), []);
  summary.homecare.due_soon_count = 1;
  summary.insurance.documents_required_count = 2;
  assert.deepEqual(
    reminderItems(summary, start).map((r) => r.triggerAtMillis),
    [start + 86400000, start + 300000],
  );
});

test("a reminder opens the item when it is the only one and never names it", () => {
  const item = (kind: "replacement" | "claim_documents" | "warranty", route: string) => ({
    kind,
    route,
    id: route,
    title: "합성 정수기 필터",
    detail: "합성 메모",
    due_on: null,
    days_left: null,
  });
  const summary = {
    homecare: { overdue_count: 1, due_soon_count: 0, warranty_expiring_count: 1 },
    insurance: { documents_required_count: 2 },
    attention: [
      item("replacement", "/homecare?tab=due&focus=a"),
      item("claim_documents", "/insurance/cases/b?focus=c"),
      item("claim_documents", "/insurance/cases/d?focus=e"),
      item("warranty", "/homecare?tab=appliances&focus=f"),
    ],
  } as unknown as Parameters<typeof reminderItems>[0];
  const items = reminderItems(summary);
  assert.deepEqual(
    items.map((r) => r.route),
    ["/homecare?tab=due&focus=a", "/insurance"],
  );
  assert.doesNotMatch(JSON.stringify(items), /합성/);
});
