import { useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import {
  daysBetween,
  formatDateKo,
  formatDayKo,
  formatDaysLeftKo,
  formatKrw,
  todaySeoul,
} from "../../shared/format";
import { invalidatePlans } from "../../shared/invalidations";
import { personLabel, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { usePaidWith } from "../../shared/PaymentMethods";
import { allAssetsOptions, calendarOptions, expensePlansOptions } from "../../shared/queries";
import { SheetLoading } from "../../shared/Skeleton";
import { Fact, Facts } from "../../shared/ui";
import { EditExpensePlanSheet } from "./ExpensePlanSheets";
import { ECONOMIC_KO } from "./moneyLabels";
import { usePaidCheck } from "./paidCheck";
import { planCadence, planNow } from "./plans";

type Plan = components["schemas"]["PlanResponse"];
type Payment = components["schemas"]["PlanCalendarItem"];

/** One plan with its editor, and whether its payment of `month` is done. */
export function PlanSheet({
  planId,
  month,
  onClose,
}: {
  planId: string;
  month: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const plans = useQuery(expensePlansOptions);
  const [editing, setEditing] = useState(false);
  const plan = plans.data?.items.find((item) => item.id === planId);
  if (!plan)
    return (
      <BottomSheet open onClose={onClose} title="지출 계획">
        {plans.data ? (
          <p className="py-3 text-[var(--text-secondary)]">삭제했거나 찾을 수 없는 지출이에요.</p>
        ) : (
          <SheetLoading query={plans} />
        )}
      </BottomSheet>
    );
  return (
    <>
      <PlanDetail plan={plan} month={month} onClose={onClose} onEdit={() => setEditing(true)} />
      {editing && (
        <EditExpensePlanSheet
          plan={plan}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void invalidatePlans(qc);
          }}
          onRemoved={() => {
            onClose();
            void invalidatePlans(qc);
          }}
        />
      )}
    </>
  );
}

function PlanDetail({
  plan,
  month,
  onClose,
  onEdit,
}: {
  plan: Plan;
  month: string;
  onClose: () => void;
  onEdit: () => void;
}) {
  const today = todaySeoul();
  const { data: people } = useHouseholdPeople();
  const paidWith = usePaidWith();
  const calendar = useQuery(calendarOptions(month));
  const now = planNow(plan, today);
  const terms = now?.terms ?? plan.versions.at(-1);
  const loans = useQuery({ ...allAssetsOptions, enabled: Boolean(terms?.loan_asset_id) });
  const insurance = useQuery({
    queryKey: ["insurance", "premium-links", "of-plan", plan.id],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/recurring-rules/{rule_id}/insurance-link", {
          params: { path: { rule_id: plan.id } },
        }),
      ),
  });
  if (!terms) return null;

  const payment = calendar.data?.items.find((item) => item.rule_id === plan.id);
  const method = paidWith(terms);
  const loan = loans.data?.items.find((asset) => asset.id === terms.loan_asset_id);
  const policy = insurance.data?.link;
  const monthly = terms.monthly_equivalent_krw;
  const next = now && !now.pending ? now.future : undefined;
  return (
    <BottomSheet
      open
      onClose={onClose}
      title={terms.title}
      subtitle={[
        terms.category,
        terms.economic_type !== "expense" && ECONOMIC_KO[terms.economic_type],
      ]
        .filter(Boolean)
        .join(", ")}
      action={
        now && (
          <button type="button" className="sb-btn-ghost" onClick={onEdit}>
            수정
          </button>
        )
      }
    >
      <p className="text-xs text-[var(--text-muted)]">{planCadence(terms)}</p>
      <p className="pb-3 text-2xl font-bold tracking-tight tabular-nums">
        {terms.expected_amount_krw === null ? "금액 미정" : formatKrw(terms.expected_amount_krw)}
      </p>

      {payment && (
        <PaymentCheck
          key={payment.rule_id}
          payment={payment}
          month={month}
          today={today}
          showAmount={payment.expected_amount_krw !== terms.expected_amount_krw}
        />
      )}

      <Facts>
        {monthly !== null && monthly !== terms.expected_amount_krw && (
          <Fact label="한 달로 나누면">{formatKrw(monthly)}</Fact>
        )}
        <Fact label="결제수단">
          {method ? (
            <Link to={method.to} className="sb-inline-btn">
              {method.name}
            </Link>
          ) : (
            "정하지 않음"
          )}
        </Fact>
        {loan && (
          <Fact label="갚는 대출">
            <Link to={`/assets?focus=${loan.id}`} className="sb-inline-btn">
              {loan.name}
            </Link>
          </Fact>
        )}
        {policy?.active && (
          <Fact label="보험 계약">
            <Link
              to={`/insurance?tab=policies&focus=${policy.policy_id}`}
              className="sb-inline-btn"
            >
              {policy.product_name}
            </Link>
          </Fact>
        )}
        <Fact label="대상자">
          {personLabel(
            people,
            terms.subject_member_id,
            terms.subject_member_id ? "individual" : "joint",
          )}
        </Fact>
        {now?.pending && <Fact label="시작">{formatDayKo(terms.effective_from, today)}</Fact>}
        {next && (
          <Fact label={`${formatDayKo(next.effective_from, today)}부터`}>
            {next.expected_amount_krw === terms.expected_amount_krw
              ? planCadence(next)
              : formatKrw(next.expected_amount_krw)}
          </Fact>
        )}
        {plan.ended_on && <Fact label="종료">{formatDateKo(plan.ended_on)}</Fact>}
        {terms.budget_treatment !== "included" && <Fact label="한 달 합계">넣지 않음</Fact>}
        {terms.foreign_amount_reference && (
          <Fact label="외화 금액">
            {[terms.foreign_amount_reference, terms.currency_reference].filter(Boolean).join(" ")}
          </Fact>
        )}
        {terms.note && <Fact label="메모">{terms.note}</Fact>}
      </Facts>
    </BottomSheet>
  );
}

function PaymentCheck({
  payment,
  month,
  today,
  showAmount,
}: {
  payment: Payment;
  month: string;
  today: string;
  showAmount: boolean;
}) {
  const check = usePaidCheck(month);
  const left = daysBetween(today, payment.due_date);
  const note = payment.checked
    ? payment.paid_on && `${formatDayKo(payment.paid_on, today)}에 체크했어요`
    : left === 0
      ? "오늘 나가요"
      : left > 0
        ? formatDaysLeftKo(left)
        : null;
  return (
    <div className="mb-2 flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface-subtle)] py-2.5 pr-2.5 pl-4">
      <div className="min-w-0">
        <p className="font-medium text-[var(--text)] tabular-nums">
          {formatDayKo(payment.due_date, today)} 납부
          {showAmount && ` ${formatKrw(payment.expected_amount_krw)}`}
        </p>
        {note && <p className="text-xs text-[var(--text-muted)]">{note}</p>}
      </div>
      <button
        type="button"
        disabled={check.disabled}
        onClick={() => check.mutate(payment)}
        className={payment.checked ? "sb-btn-ghost" : "sb-btn-primary"}
      >
        {payment.checked ? "체크 풀기" : "납부 체크"}
      </button>
    </div>
  );
}
