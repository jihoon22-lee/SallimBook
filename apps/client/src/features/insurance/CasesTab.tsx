import { useQuery } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { errorMessageKo } from "../../platform/api";
import { formatDayKo, formatKrw, todaySeoul } from "../../shared/format";
import {
  ownerMatches,
  personLabel,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Amount, Row, Rows, Section, SectionColumns, Status } from "../../shared/ui";
import { PersonFilter } from "./parts";
import { casesOptions } from "./queries";

type Case = components["schemas"]["CaseListItem"];

/**
 * What a case still waits for. Answers of older servers may leave the counts out. Receipts left
 * unclaimed in a case that was marked as finished are a decision, not something to do.
 */
function followUp(item: Case): Case["follow_up"] | undefined {
  const next = item.follow_up as Case["follow_up"] | undefined;
  return next && item.financial_state === "settled" ? { ...next, unlinked_expense_count: 0 } : next;
}

function waitsFor(item: Case): boolean {
  const next = followUp(item);
  return Boolean(
    next &&
    (next.unlinked_expense_count ||
      next.documents_required_count ||
      next.reviewing_count ||
      next.below_decision_count ||
      next.insurance_returned_krw !== "0"),
  );
}

export function CasesTab({
  who,
  onWho,
  review,
  onReview,
  onAdd,
}: {
  who: OwnerFilterValue;
  onWho: (next: OwnerFilterValue) => void;
  /** Shows only cases with something left to check. */
  review: boolean;
  onReview: (next: boolean) => void;
  onAdd: () => void;
}) {
  const { data: people } = useHouseholdPeople();
  const query = useQuery(casesOptions);
  const everything = query.data?.items;
  if (!everything) {
    return query.isError ? (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const mine = everything.filter((item) => ownerMatches(who, item.patient_member_id, "individual"));
  const waiting = mine.filter(waitsFor);
  const shown = [...(review ? waiting : mine)].sort((a, b) => b.start_on.localeCompare(a.start_on));
  const groups = [
    { title: "진행 중", items: shown.filter((item) => item.financial_state !== "settled") },
    { title: "끝난 사건", items: shown.filter((item) => item.financial_state === "settled") },
  ].filter((group) => group.items.length > 0);
  const today = todaySeoul();

  return (
    <>
      <PersonFilter
        value={who}
        onChange={onWho}
        aside={
          (waiting.length > 0 || review) && (
            <button
              type="button"
              aria-pressed={review}
              onClick={() => onReview(!review)}
              className={`sb-btn-ghost -mr-2.5 ${
                review ? "bg-[var(--accent-soft)] text-[var(--accent-text)]" : ""
              }`}
            >
              확인할 사건 {waiting.length}
            </button>
          )
        }
      />
      <div className="space-y-3.5">
        {groups.length === 0 ? (
          review ? (
            <EmptyState
              title="지금 확인할 사건이 없어요"
              action={
                <button type="button" className="sb-btn-secondary" onClick={() => onReview(false)}>
                  모든 사건 보기
                </button>
              }
            />
          ) : (
            <EmptyState
              title={everything.length === 0 ? "아직 적은 사건이 없어요" : "적은 사건이 없어요"}
              description="병원에 간 일을 사건으로 만들면 영수증부터 청구, 받은 보험금까지 한곳에서 볼 수 있어요."
              action={
                <button type="button" className="sb-btn-primary" onClick={onAdd}>
                  보험 사건 추가
                </button>
              }
            />
          )
        ) : (
          <SectionColumns>
            {groups.map((group) => (
              <Section
                key={group.title}
                title={group.title}
                aside={<span className="text-xs text-[var(--text-muted)]">부담한 돈</span>}
              >
                <Rows label={group.title}>
                  {group.items.map((item) => (
                    <Row
                      key={item.id}
                      title={item.title}
                      to={`/insurance/cases/${item.id}`}
                      sub={[
                        who === "all" && personLabel(people, item.patient_member_id, "individual"),
                        formatDayKo(item.start_on, today),
                        ...nextSteps(item),
                      ]}
                      amount={<Amount krw={item.net_burden_krw} />}
                    />
                  ))}
                </Rows>
              </Section>
            ))}
          </SectionColumns>
        )}
        {review && groups.length > 0 && (
          <p className="px-1 text-xs text-[var(--text-muted)]">
            청구하지 않은 영수증, 심사 중인 청구, 보험사가 정한 금액보다 덜 받은 보험금이 있는
            사건이에요.
          </p>
        )}
      </div>
    </>
  );
}

/** Only what someone could act on or is waiting for, worst first. */
function nextSteps(item: Case) {
  const next = followUp(item);
  if (!next) return [];
  return [
    next.documents_required_count > 0 && (
      <Status key="documents" tone="danger">
        서류 보완 필요
      </Status>
    ),
    next.below_decision_count > 0 && (
      <Status key="unpaid" tone="warning">
        덜 받은 보험금
      </Status>
    ),
    next.reviewing_count > 0 && <Status key="reviewing">심사 중</Status>,
    next.unlinked_expense_count > 0 && (
      <Status key="unclaimed">청구 안 한 영수증 {next.unlinked_expense_count}건</Status>
    ),
    next.insurance_returned_krw !== "0" && (
      <Status key="returned">돌려준 보험금 {formatKrw(next.insurance_returned_krw)}</Status>
    ),
  ];
}
