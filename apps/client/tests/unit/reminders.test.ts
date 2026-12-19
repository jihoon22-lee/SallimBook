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
