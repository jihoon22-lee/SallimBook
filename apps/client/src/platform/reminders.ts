import type { components } from "@sallimbook/api-client";
import type { NativeReminderItem } from "./nativeAuth";
/** Next upcoming 09:00 KST (UTC+9) timestamp in milliseconds. */
export function nextMorningKstMillis(offsetMinutes = 0, now = Date.now()): number {
  const kstOffsetMs = 9 * 60 * 60 * 1000;
  const kstNow = new Date(now + kstOffsetMs);
  const targetUtc = Date.UTC(
    kstNow.getUTCFullYear(),
    kstNow.getUTCMonth(),
    kstNow.getUTCDate(),
    9,
    offsetMinutes,
    0,
    0,
  );
  let targetEpoch = targetUtc - kstOffsetMs;
  if (targetEpoch <= now) {
    targetEpoch += 24 * 60 * 60 * 1000;
  }
  return targetEpoch;
}

type DueSummary = Pick<
  components["schemas"]["HouseholdOverviewResponse"],
  "homecare" | "insurance"
>;

export function reminderItems(overview: DueSummary, now = Date.now()): NativeReminderItem[] {
  const items: NativeReminderItem[] = [];
  if ((overview.homecare?.overdue_count ?? 0) + (overview.homecare?.due_soon_count ?? 0) > 0) {
    items.push({
      id: "homecare-due",
      title: "살림북 · 소모품 교체 알림",
      body: "최근 확인한 교체 예정 항목이 있어요. 최신 내역을 확인해 주세요.",
      triggerAtMillis: nextMorningKstMillis(0, now),
      route: "/homecare?tab=due",
    });
  }
  if (overview.insurance.documents_required_count > 0) {
    items.push({
      id: "insurance-docs",
      title: "살림북 · 보험 청구 서류 확인",
      body: "최근 확인한 서류 보완 요청이 있어요. 진행 상황을 확인해 주세요.",
      triggerAtMillis: nextMorningKstMillis(5, now),
      route: "/insurance",
    });
  }
  return items;
}
