import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { errorMessageKo } from "../../platform/api";
import { addKrw, formatDayKo, formatKrw, formatKrwPlain, todaySeoul } from "../../shared/format";
import type { LinkTarget } from "../../shared/links";
import {
  ownerMatches,
  personLabel,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { usePaidWith } from "../../shared/PaymentMethods";
import { expensePlansOptions } from "../../shared/queries";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Amount, Row, Rows, Section, SectionColumns } from "../../shared/ui";
import { ECONOMIC_KO } from "./moneyLabels";
import { planCadence, planNow, planOrder, type PlanTerms } from "./plans";

/** A short list is read faster than it is searched. */
const SEARCH_FROM = 9;

/** Everything paid again and again, as amounts per month, grouped by what the money is for. */
export function ExpensePlansTab({
  ownerFilter,
  onShowEveryone,
  target,
  added,
  onOpenPlan,
  onAdd,
}: {
  ownerFilter: OwnerFilterValue;
  onShowEveryone: () => void;
  /** Plan a link points at: its detail opens. */
  target: LinkTarget | null;
  /** Plan just added: its row is highlighted. */
  added: string | null;
  onOpenPlan: (planId: string) => void;
  onAdd: () => void;
}) {
  const { data: people } = useHouseholdPeople();
  const paidWith = usePaidWith();
  const query = useQuery(expensePlansOptions);
  const [search, setSearch] = useState("");
  const today = todaySeoul();

  const everything = query.data?.items;
  const handled = useRef<LinkTarget | null>(null);
  useEffect(() => {
    if (!target || !everything || handled.current === target) return;
    handled.current = target;
    const terms = everything.find((plan) => plan.id === target.id)?.versions.at(-1);
    if (terms && !matches(ownerFilter, terms)) onShowEveryone();
    onOpenPlan(target.id);
  }, [target, everything, ownerFilter, onShowEveryone, onOpenPlan]);

  if (!everything) {
    return query.isError ? (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const mine = everything
    .flatMap((plan) => planNow(plan, today) ?? [])
    .filter(({ terms }) => matches(ownerFilter, terms))
    .map((entry) => ({ ...entry, method: paidWith(entry.terms)?.name }));
  const words = search.trim().toLowerCase();
  const found = words
    ? mine.filter(({ terms, method }) =>
        [terms.title, terms.category, method].some((text) => text?.toLowerCase().includes(words)),
      )
    : mine;
  const plans = found.sort((a, b) => planOrder(a.terms) - planOrder(b.terms));
  const running = plans.filter((entry) => !entry.pending);
  const counted = running.filter(({ terms }) => terms.budget_treatment === "included");
  const groups = [
    ...Object.entries(ECONOMIC_KO).map(([id, label]) => ({
      label,
      rows: counted.filter(({ terms }) => terms.economic_type === id),
      total: true,
    })),
    {
      label: "합계에서 뺀 지출",
      rows: running.filter(({ terms }) => terms.budget_treatment !== "included"),
      total: false,
    },
    { label: "시작 전", rows: plans.filter((entry) => entry.pending), total: false },
  ].filter((group) => group.rows.length > 0);

  const row = ({ plan, terms, future, pending, method }: (typeof plans)[number]) => {
    const monthly = terms.monthly_equivalent_krw;
    return (
      <Row
        key={plan.id}
        title={terms.title}
        sub={[
          planCadence(terms),
          method,
          terms.subject_member_id && personLabel(people, terms.subject_member_id, "individual"),
          pending
            ? `${formatDayKo(terms.effective_from, today)}부터`
            : future && `${formatDayKo(future.effective_from, today)}부터 바뀜`,
        ]}
        amount={<Amount krw={terms.expected_amount_krw} empty="금액 미정" />}
        amountSub={
          monthly !== null && monthly !== terms.expected_amount_krw
            ? `한 달 ${formatKrwPlain(monthly)}`
            : undefined
        }
        focused={plan.id === added}
        onOpen={() => onOpenPlan(plan.id)}
      />
    );
  };

  return (
    <div className="space-y-3.5">
      {mine.length >= SEARCH_FROM && (
        <input
          type="search"
          aria-label="지출 계획 검색"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="이름, 분류, 결제수단으로 찾기"
          className="sb-input"
        />
      )}

      {mine.length === 0 ? (
        <EmptyState
          title={
            everything.length === 0
              ? "아직 등록한 지출 계획이 없어요"
              : "여기에 해당하는 지출 계획이 없어요"
          }
          description="관리비, 통신비, 보험료, 구독료, 적금처럼 다달이 나가는 돈을 적어 두면 날짜별로 챙겨 줘요."
          action={
            <button type="button" className="sb-btn-primary" onClick={onAdd}>
              지출 계획 추가
            </button>
          }
        />
      ) : plans.length === 0 ? (
        <EmptyState title="찾는 지출 계획이 없어요" description="다른 말로 찾아 보세요." />
      ) : (
        <>
          <MonthlyTotal terms={counted.map((entry) => entry.terms)} searching={words !== ""} />
          <SectionColumns>
            {groups.map((group) => (
              <Section
                key={group.label}
                title={group.label}
                aside={group.total && <Subtotal terms={group.rows.map((entry) => entry.terms)} />}
              >
                <Rows label={group.label}>{group.rows.map(row)}</Rows>
              </Section>
            ))}
          </SectionColumns>
        </>
      )}
    </div>
  );
}

function matches(filter: OwnerFilterValue, terms: PlanTerms) {
  return ownerMatches(
    filter,
    terms.subject_member_id,
    terms.subject_member_id ? "individual" : "joint",
  );
}

/** The server rounds each plan to a month; this only adds those amounts. */
function monthlyTotal(terms: PlanTerms[]) {
  return addKrw(terms.map((t) => t.monthly_equivalent_krw));
}

function MonthlyTotal({ terms, searching }: { terms: PlanTerms[]; searching: boolean }) {
  const unknown = terms.filter((t) => t.expected_amount_krw === null).length;
  const everyFewDays = terms.filter(
    (t) => t.expected_amount_krw !== null && t.monthly_equivalent_krw === null,
  ).length;
  return (
    <Section
      title={searching ? "찾은 지출의 한 달 금액" : "한 달에 나가는 돈"}
      aside={
        <span className="text-xs text-[var(--text-muted)] tabular-nums">
          {terms.length - unknown - everyFewDays}건
        </span>
      }
      className="pb-4"
    >
      <p className="mt-1 text-2xl font-bold tracking-tight tabular-nums">
        {formatKrw(monthlyTotal(terms))}
      </p>
      {unknown > 0 && (
        <p className="text-xs text-[var(--text-muted)]">
          금액을 정하지 않은 {unknown}건은 빠져 있어요.
        </p>
      )}
      {everyFewDays > 0 && (
        <p className="text-xs text-[var(--text-muted)]">
          며칠마다 내는 {everyFewDays}건은 한 달 금액으로 나눌 수 없어 빠져 있어요.
        </p>
      )}
    </Section>
  );
}

function Subtotal({ terms }: { terms: PlanTerms[] }) {
  if (terms.every((t) => t.monthly_equivalent_krw === null)) return null;
  return <Amount krw={monthlyTotal(terms)} className="text-lg font-bold" />;
}
