import { currentMonthSeoul } from "./format";

/** For lists saved before the server sent the name of each record. */
const ENTITY_KO: Record<string, string> = {
  asset: "자산",
  financial_account: "계좌",
  asset_month: "월말 금액",
  card: "카드",
  recurring_rule: "지출 계획",
  expense_plan_check: "납부 체크",
  obligation: "예정 지출",
  fixed_settlement: "납부",
  cash_record: "수입",
  expected_income: "예상 수입",
  bonus_award: "상여",
  income_conversion: "수입 입력 방식",
  insurance_policy: "보험 계약",
  insurance_coverage: "보험 담보",
  policy_premium_link: "보험료 연결",
  insurance_case: "보험 사건",
  medical_node: "진료 기록",
  medical_expense: "의료비",
  medical_refund: "의료비 환불",
  insurance_claim: "보험 청구",
  insurance_payout: "보험금",
  insurance_return: "보험금 반환",
  payout_allocation: "보험금 배분",
  appliance: "가전",
  consumable: "소모품",
  appliance_consumable: "교체 주기",
  stock_movement: "재고",
  consumable_replacement: "소모품 교체",
  consumable_order: "소모품 주문",
  household_person: "가족",
  document: "서류",
};

const ACTION_KO: Record<string, string> = {
  create: "등록",
  update: "수정",
  delete: "삭제",
  archive: "사용 종료",
  confirm: "마감",
  reopen: "마감 열기",
  sync_scope: "대상 정리",
  correct: "정정",
  void: "취소",
  convert: "변경",
  regenerate: "일정 갱신",
  reschedule: "일정 변경",
  skip: "건너뛰기",
  unskip: "건너뛰기 취소",
  complete: "완료",
  settle: "납부",
  void_settlement: "납부 취소",
  revoke: "해제",
};

/** Records named after what they belong to, so the verb has to say what they are. */
const EVENT_KO: Record<string, Record<string, string>> = {
  asset_month: { create: "금액 입력", update: "금액 입력" },
  expense_plan_check: { create: "납부 체크", delete: "납부 체크 해제", void: "납부 체크 해제" },
  cash_record: { create: "기록" },
  insurance_payout: { create: "수령" },
  insurance_return: { create: "기록" },
  payout_allocation: {
    create: "보험금 배분",
    update: "보험금 배분 수정",
    void: "보험금 배분 취소",
  },
  insurance_claim: { create: "보험 청구", update: "청구 상태 변경", void: "보험 청구 취소" },
  insurance_coverage: { create: "담보 등록", update: "담보 수정", archive: "담보 종료" },
  policy_premium_link: {
    create: "보험료 연결",
    delete: "보험료 연결 해제",
    void: "보험료 연결 해제",
  },
  medical_node: {
    create: "진료 추가",
    update: "진료 수정",
    archive: "진료 삭제",
    void: "진료 삭제",
  },
  medical_expense: { create: "의료비 기록", correct: "의료비 정정", void: "의료비 취소" },
  medical_refund: { create: "의료비 환불", void: "의료비 환불 취소" },
  appliance_consumable: { create: "교체 주기 등록", update: "교체 주기 수정" },
  stock_movement: { create: "재고 변경", void: "재고 변경 취소" },
  consumable_replacement: { create: "교체", void: "교체 취소" },
  consumable_order: { create: "구매 예정", update: "주문 변경" },
  document: { complete: "첨부", delete: "첨부 삭제" },
};

export interface ActivityLike {
  entity_type: string;
  action: string;
  target_name?: string | null;
  /** Other records changed the same way in the same save. */
  related_count?: number;
}

/** "11월 관리비 납부 체크", "정수기 필터 교체". Never shows an internal code. */
export function activityTitle(event: ActivityLike, currentMonth = currentMonthSeoul()): string {
  const { entity_type: kind, target_name: name } = event;
  const action = event.action.split(".").pop()!;
  const verb = ACTION_KO[action] ?? "변경";
  const more = event.related_count ? ` 외 ${event.related_count}건` : "";
  if (!name) return `${ENTITY_KO[kind] ?? "기록"}${more} ${verb}`;
  // A month of this year reads without the year.
  const year = `${currentMonth.slice(0, 4)}년 `;
  const subject = /^\d{4}년 \d{1,2}월 /.test(name) && name.startsWith(year) ? name.slice(6) : name;
  return `${subject}${more} ${EVENT_KO[kind]?.[action] ?? verb}`;
}
