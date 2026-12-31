import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Circle } from "lucide-react";
import type { components } from "@sallimbook/api-client";
import { errorMessageKo } from "../../platform/api";
import {
  addKrw,
  currentMonthSeoul,
  dayParts,
  formatDayKo,
  formatKrw,
  formatMonthShortKo,
} from "../../shared/format";
import { useLinkedItem, type LinkTarget } from "../../shared/links";
import {
  ownerMatches,
  personLabel,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { usePaidWith } from "../../shared/PaymentMethods";
import { calendarOptions, expensePlansOptions } from "../../shared/queries";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Amount, DayLead, Row, Rows, Section, SectionColumns } from "../../shared/ui";
import { ECONOMIC_KO } from "./moneyLabels";
import { usePaidCheck } from "./paidCheck";

type Payment = components["schemas"]["PlanCalendarItem"];

/** What is paid in one month, by date: what is still to come first, then what is done. */
export function PaymentCalendarTab({
  month,
  ownerFilter,
  onShowEveryone,
  target,
  onOpenPlan,
  onAdd,
}: {
  month: string;
  ownerFilter: OwnerFilterValue;
  onShowEveryone: () => void;
  /** Plan a link points at: its detail opens. */
  target: LinkTarget | null;
  onOpenPlan: (planId: string) => void;
  onAdd: () => void;
}) {
  const { data: people } = useHouseholdPeople();
  const paidWith = usePaidWith();
  const query = useQuery(calendarOptions(month));
  // A payment opens its plan, which may have nothing to pay in this month.
  const plans = useQuery(expensePlansOptions);
  const check = usePaidCheck(month);
  const [opened, setOpened] = useState<string | null>(null);

  const everything = query.data?.items;
  useLinkedItem(target, [query, plans], {
    find: (id) => plans.data?.items.find((plan) => plan.id === id)?.id,
    open: (id) => {
      const item = everything?.find((payment) => payment.rule_id === id);
      if (item && !matches(ownerFilter, item)) onShowEveryone();
      setOpened(id);
      onOpenPlan(id);
    },
  });

  if (!everything) {
    return query.isError ? (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const monthKo = formatMonthShortKo(month, currentMonthSeoul());
  const items = everything.filter((item) => matches(ownerFilter, item));
  if (items.length === 0)
    return (
      <EmptyState
        title={`${monthKo}에 낼 것이 없어요`}
        description="지출 계획에 납부일을 적어 두면 날짜별로 모아 보여 줘요."
        action={
          <button type="button" className="sb-btn-primary" onClick={onAdd}>
            지출 계획 추가
          </button>
        }
      />
    );

  const remaining = items.filter((item) => !item.checked);
  const done = items.filter((item) => item.checked);
  const counted = (rows: Payment[]) => rows.filter((item) => item.budget_treatment === "included");
  const unknown = counted(remaining).filter((item) => item.expected_amount_krw === null).length;
  const list = (rows: Payment[]) => (
    <Rows>
      {rows.map((item, index) => (
        <PaymentRow
          key={item.rule_id}
          item={item}
          repeated={rows[index - 1]?.due_date === item.due_date}
          detail={[
            item.checked &&
              item.paid_on &&
              item.paid_on !== item.due_date &&
              `${formatDayKo(item.paid_on)}에 체크`,
            paidWith(item)?.name,
            item.economic_type !== "expense" && ECONOMIC_KO[item.economic_type],
            item.subject_member_id && personLabel(people, item.subject_member_id, "individual"),
            item.budget_treatment !== "included" && "합계에서 뺌",
          ]}
          focused={item.rule_id === opened}
          disabled={check.disabled}
          onOpen={() => onOpenPlan(item.rule_id)}
          onToggle={() => check.mutate(item)}
        />
      ))}
    </Rows>
  );

  return (
    <div className="space-y-3.5">
      <section aria-label={`${monthKo} 납부`} className="sb-section pb-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h2 className="sb-section-title">
            {remaining.length > 0 ? `${monthKo}에 남은 납부` : `${monthKo} 납부를 모두 마쳤어요`}
          </h2>
          <p className="text-xs text-[var(--text-muted)] tabular-nums">
            {items.length}건 중 {done.length}건 냄
          </p>
        </div>
        <p className="mt-1 text-2xl font-bold tracking-tight tabular-nums">
          {formatKrw(
            addKrw(
              counted(remaining.length > 0 ? remaining : done).map(
                (item) => item.expected_amount_krw,
              ),
            ),
          )}
        </p>
        {unknown > 0 && (
          <p className="text-xs text-[var(--text-muted)]">
            금액을 정하지 않은 {unknown}건은 빠져 있어요.
          </p>
        )}
        <div
          role="progressbar"
          aria-label="납부를 체크한 건수"
          aria-valuemin={0}
          aria-valuemax={items.length}
          aria-valuenow={done.length}
          className="mt-3 h-2 overflow-hidden rounded-full bg-[var(--surface-subtle)]"
        >
          <div
            className="h-full rounded-full bg-[var(--accent)]"
            style={{ width: `${(done.length / items.length) * 100}%` }}
          />
        </div>
      </section>

      <SectionColumns>
        {remaining.length > 0 && <Section title="남은 납부">{list(remaining)}</Section>}
        {done.length > 0 && <Section title="낸 것">{list(done)}</Section>}
      </SectionColumns>
    </div>
  );
}

function matches(filter: OwnerFilterValue, item: Payment) {
  return ownerMatches(
    filter,
    item.subject_member_id,
    item.subject_member_id ? "individual" : "joint",
  );
}

function PaymentRow({
  item,
  repeated,
  detail,
  focused,
  disabled,
  onOpen,
  onToggle,
}: {
  item: Payment;
  /** The row above has the same date, so only screen readers hear it again. */
  repeated: boolean;
  detail: Array<string | false | null | undefined>;
  focused: boolean;
  disabled: boolean;
  onOpen: () => void;
  onToggle: () => void;
}) {
  const { day, weekday } = dayParts(item.due_date);
  const Icon = item.checked ? CheckCircle2 : Circle;
  return (
    <Row
      lead={
        repeated ? (
          <span className="w-8 shrink-0">
            <span className="sr-only">
              {day}일 {weekday}
            </span>
          </span>
        ) : (
          <DayLead day={day} weekday={weekday} />
        )
      }
      title={item.title}
      sub={detail}
      amount={<Amount krw={item.expected_amount_krw} empty="금액 미정" />}
      focused={focused}
      onOpen={onOpen}
      end={
        <button
          type="button"
          aria-pressed={item.checked}
          aria-label={`${item.title} 납부 체크`}
          disabled={disabled}
          onClick={onToggle}
          className="sb-icon-btn sb-above -mr-2.5 -ml-1"
        >
          <Icon
            className={`h-6 w-6 ${item.checked ? "text-[var(--accent)]" : "text-[var(--border-strong)]"}`}
          />
        </button>
      }
    />
  );
}
