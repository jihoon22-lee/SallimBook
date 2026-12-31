import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { errorMessageKo } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { addKrw, formatKrw } from "../../shared/format";
import type { LinkTarget } from "../../shared/links";
import {
  ownerMatches,
  personLabel,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import {
  Amount,
  CopyTail,
  Fact,
  Facts,
  Row,
  Rows,
  Section,
  SectionColumns,
  Status,
} from "../../shared/ui";
import { POLICY_STATUS_KO } from "./caseLabels";
import { PersonFilter } from "./parts";
import { policyTail, useCopyPolicyNumber } from "./policyNumber";
import { PolicySheet } from "./PolicySheet";
import { insuranceSummaryOptions, policiesOptions } from "./queries";

type Schema = components["schemas"];
type Policy = Schema["PolicyResponse"];

/** A policy shows for the person it covers and for the person who holds it. */
const belongsTo = (policy: Policy, who: OwnerFilterValue) =>
  ownerMatches(who, policy.insured_member_id, "individual") ||
  ownerMatches(who, policy.policyholder_member_id, "individual");

/** The order of the family filter above the list, after whoever is looking. */

/** Policies in force by the person they cover. The last digits copy the whole number. */
export function PoliciesTab({
  who,
  onWho,
  target,
  added,
  onAdd,
}: {
  who: OwnerFilterValue;
  onWho: (next: OwnerFilterValue) => void;
  /** Policy a link points at: its detail opens. */
  target: LinkTarget | null;
  /** Policy just added: its row is highlighted. */
  added: string | null;
  onAdd: () => void;
}) {
  const { data: people } = useHouseholdPeople();
  const query = useQuery(policiesOptions);
  const summary = useQuery(insuranceSummaryOptions);
  const copyNumber = useCopyPolicyNumber();
  const [detailId, setDetailId] = useState<string | null>(null);
  const [showEnded, setShowEnded] = useState(false);

  const everything = query.data?.items;
  const handled = useRef<LinkTarget | null>(null);
  useEffect(() => {
    if (!target || !everything || handled.current === target) return;
    handled.current = target;
    const policy = everything.find((item) => item.id === target.id);
    if (!policy) return;
    if (!belongsTo(policy, who)) onWho("all");
    setDetailId(policy.id);
  }, [target, everything, who, onWho]);

  if (!everything) {
    return query.isError ? (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const shown = everything.filter((policy) => belongsTo(policy, who));
  const inForce = shown.filter((policy) => policy.status === "active");
  const ended = shown.filter((policy) => policy.status !== "active");
  const money = new Map(summary.data?.policies.map((row) => [row.policy_id, row]));
  /** Null when no premium was written down, which is not a premium of 0 won. */
  const premiumOf = (policy: Policy) => {
    const monthly = money.get(policy.id)?.monthly_premium_krw;
    return monthly && monthly !== "0" ? monthly : null;
  };
  const placeOf = (personId: string | null) => {
    const family = people ?? [];
    const place = family.findIndex((person) => person.id === personId);
    return place < 0 ? family.length : place;
  };
  const groups = [...new Set(inForce.map((policy) => policy.insured_member_id ?? null))]
    .sort((a, b) => placeOf(a) - placeOf(b))
    .map((personId) => ({
      personId,
      name: personId ? personLabel(people, personId, "individual") : "보장받는 사람 미입력",
      policies: inForce.filter((policy) => (policy.insured_member_id ?? null) === personId),
    }));

  const row = (policy: Policy) => {
    const tail = policy.has_number ? policyTail(policy.masked_number) : null;
    return (
      <Row
        key={policy.id}
        title={policy.product_name}
        focused={policy.id === added}
        onOpen={() => setDetailId(policy.id)}
        sub={[
          policy.insurer,
          tail && (
            <CopyTail
              tail={tail}
              label={`${policy.product_name} 증권번호 복사, 끝자리 ${tail}`}
              onCopy={() => void copyNumber(policy.id, policy.product_name)}
            />
          ),
          policy.status !== "active" && (
            <Status key="status">{POLICY_STATUS_KO[policy.status]}</Status>
          ),
        ]}
        amount={
          policy.status === "active" && summary.data ? (
            <Amount krw={premiumOf(policy)} />
          ) : undefined
        }
      />
    );
  };

  return (
    <>
      <PersonFilter
        value={who}
        onChange={onWho}
        aside={inForce.length > 0 && `유지 중인 보험 ${inForce.length}개, 한 달 보험료`}
      />
      <div className="space-y-3.5">
        {summary.isError && (
          <ErrorBanner
            message={"보험료 합계를 불러오지 못했어요. " + errorMessageKo(summary.error)}
            onRetry={() => void summary.refetch()}
          />
        )}
        {inForce.length === 0 ? (
          <EmptyState
            title={
              everything.length === 0 ? "아직 등록한 보험이 없어요" : "유지 중인 보험이 없어요"
            }
            description="보험을 등록하면 증권번호를 바로 복사하고, 보험료와 받은 보험금을 함께 볼 수 있어요."
            action={
              <button type="button" className="sb-btn-primary" onClick={onAdd}>
                보험 계약 추가
              </button>
            }
          />
        ) : (
          <SectionColumns>
            {groups.map((group) => {
              const known = group.policies.flatMap((policy) => premiumOf(policy) ?? []);
              const missing = group.policies.length - known.length;
              return (
                <Section
                  key={group.personId ?? "nobody"}
                  title={group.name}
                  aside={
                    known.length > 0 && <Amount krw={addKrw(known)} className="text-lg font-bold" />
                  }
                >
                  <Rows label={`${group.name} 보험`}>{group.policies.map(row)}</Rows>
                  {summary.data && known.length > 0 && missing > 0 && (
                    <p className="border-t border-[var(--border)] py-2.5 text-xs text-[var(--text-muted)]">
                      보험료를 적지 않은 {missing}개는 합계에서 뺐어요.
                    </p>
                  )}
                </Section>
              );
            })}
            {who === "all" && summary.data && <Totals summary={summary.data} />}
          </SectionColumns>
        )}

        {ended.length > 0 && (
          <button type="button" className="sb-btn-ghost w-full" onClick={() => setShowEnded(true)}>
            끝난 보험 {ended.length}개 보기
          </button>
        )}
      </div>

      {showEnded && (
        <BottomSheet open onClose={() => setShowEnded(false)} title="끝난 보험">
          <Rows>{ended.map(row)}</Rows>
        </BottomSheet>
      )}
      {detailId && (
        <PolicySheet key={detailId} policyId={detailId} onClose={() => setDetailId(null)} />
      )}
    </>
  );
}

/** Premiums and benefits of the whole household, with what the sums leave out. */
function Totals({ summary }: { summary: Schema["InsuranceSummaryResponse"] }) {
  return (
    <Section title="가족 전체" className="pb-3">
      <Facts>
        {summary.monthly_premium_krw !== "0" && (
          <Fact label="한 달 보험료">{formatKrw(summary.monthly_premium_krw)}</Fact>
        )}
        {summary.paid_total_krw !== "0" && (
          <Fact label="지금까지 낸 보험료">{formatKrw(summary.paid_total_krw)}</Fact>
        )}
        <Fact label="받은 보험금">{formatKrw(summary.received_krw)}</Fact>
        {summary.unassigned_received_krw !== "0" && (
          <Fact label="그중 계약을 정하지 않은 돈">
            {formatKrw(summary.unassigned_received_krw)}
          </Fact>
        )}
      </Facts>
      {summary.paid_total_krw !== "0" && (
        <p className="sb-hint">
          낸 보험료에는 지출 계획으로 계산한 달이 들어 있어요.
          {summary.paid_unknown_count > 0 &&
            ` 보험료를 모르는 ${summary.paid_unknown_count}개는 뺐어요.`}
        </p>
      )}
    </Section>
  );
}
