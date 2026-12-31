import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { BottomSheet } from "../../shared/BottomSheet";
import { DocumentSection } from "../../shared/DocumentSection";
import { formatDateKo, formatDayKo, formatKrw, todaySeoul } from "../../shared/format";
import { personLabel, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { expensePlansOptions } from "../../shared/queries";
import { MissingParts } from "../../shared/Skeleton";
import { Amount, Fact, Facts, Row, Rows, Status } from "../../shared/ui";
import { useReveal } from "../auth/useReveal";
import { planCadence, planNow } from "../living/plans";
import { claimState, POLICY_STATUS_KO } from "./caseLabels";
import { Memo, SheetSection } from "./parts";
import { loadPolicyNumber, policyTail, useCopyPolicyNumber } from "./policyNumber";
import { EditPolicySheet } from "./PolicySheets";
import { PremiumSheet } from "./PremiumSheet";
import {
  casesOptions,
  claimsOptions,
  insuranceSummaryOptions,
  policiesOptions,
  premiumLinksOptions,
} from "./queries";

type Schema = components["schemas"];
type Policy = Schema["PolicyResponse"];

type Over = { kind: "edit"; changeNumber: boolean } | { kind: "premium" };

/** Everything known about one policy, what pays for it and what was claimed with it. */
export function PolicySheet({ policyId, onClose }: { policyId: string; onClose: () => void }) {
  const policies = useQuery(policiesOptions);
  const [over, setOver] = useState<Over | null>(null);
  const back = () => setOver(null);
  const policy = policies.data?.items.find((row) => row.id === policyId);
  if (!policy) return null;
  return (
    <>
      <PolicyDetail policy={policy} onClose={onClose} onOver={setOver} />
      {over?.kind === "edit" && (
        <EditPolicySheet
          policyId={policy.id}
          changeNumber={over.changeNumber}
          onClose={back}
          onRemoved={onClose}
        />
      )}
      {over?.kind === "premium" && <PremiumSheet policy={policy} onClose={back} />}
    </>
  );
}

function PolicyDetail({
  policy,
  onClose,
  onOver,
}: {
  policy: Policy;
  onClose: () => void;
  onOver: (next: Over) => void;
}) {
  const { data: people } = useHouseholdPeople();
  const summary = useQuery(insuranceSummaryOptions);
  const links = useQuery(premiumLinksOptions(policy.id));
  const plans = useQuery(expensePlansOptions);
  const claims = useQuery(claimsOptions({ policy_id: policy.id }));
  const money = summary.data?.policies.find((row) => row.policy_id === policy.id);
  const today = todaySeoul();
  const linked = (links.data?.items ?? []).filter((link) => link.active);
  const paidBy = linked.map((link) => {
    const plan = plans.data?.items.find((row) => row.id === link.rule_id);
    return {
      id: link.rule_id,
      title: link.rule.versions.at(-1)?.title ?? "지출 계획",
      now: plan && planNow(plan, today),
    };
  });
  const nameOf = (id: string | null | undefined) => personLabel(people, id, "individual");
  const holder = policy.policyholder_member_id;
  const active = policy.status === "active";
  // The server counts a policy without a linked plan as 0, which is not a premium of 0 won.
  const monthly = active && linked.length > 0 ? money?.monthly_premium_krw : null;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={policy.product_name}
      subtitle={[policy.insurer, !active && POLICY_STATUS_KO[policy.status]]
        .filter(Boolean)
        .join(", ")}
      action={
        <button
          type="button"
          className="sb-btn-ghost"
          onClick={() => onOver({ kind: "edit", changeNumber: false })}
        >
          수정
        </button>
      }
    >
      <MissingParts queries={[links, summary, plans, claims]} />
      {active && (
        <>
          <p className="text-xs text-[var(--text-muted)]">한 달 보험료</p>
          <p className="pb-3 text-2xl font-bold tracking-tight tabular-nums">
            {!links.data || !summary.data
              ? links.isFetching || summary.isFetching
                ? "확인하는 중"
                : "확인하지 못했어요"
              : monthly && monthly !== "0"
                ? formatKrw(monthly)
                : linked.length > 0
                  ? "금액 미정"
                  : "미입력"}
          </p>
        </>
      )}

      <Facts>
        <PolicyNumber policy={policy} onAdd={() => onOver({ kind: "edit", changeNumber: true })} />
        {policy.insured_member_id && (
          <Fact label="보장받는 사람">{nameOf(policy.insured_member_id)}</Fact>
        )}
        {holder && holder !== policy.insured_member_id && (
          <Fact label="계약한 사람">{nameOf(holder)}</Fact>
        )}
        <Fact label="보장 기간">
          {formatDateKo(policy.coverage_start)}부터
          {policy.coverage_end && ` ${formatDateKo(policy.coverage_end)}까지`}
        </Fact>
        {money?.paid_total_krw && (
          <Fact label="지금까지 낸 보험료">
            {formatKrw(money.paid_total_krw)}
            {(money.estimated_months > 0 || money.unknown_months > 0) && (
              <span className="block text-xs font-normal text-[var(--text-muted)]">
                {money.unknown_months > 0
                  ? `금액을 모르는 ${money.unknown_months}개월은 뺐어요`
                  : `${money.estimated_months}개월은 지출 계획으로 계산했어요`}
              </span>
            )}
          </Fact>
        )}
        {money && money.received_krw !== "0" && (
          <Fact label="받은 보험금">
            {formatKrw(money.received_krw)}
            {money.recovery_percent != null && (
              <span className="block text-xs font-normal text-[var(--text-muted)]">
                낸 보험료의 {money.recovery_percent}%
              </span>
            )}
          </Fact>
        )}
        {policy.note && (
          <Fact label="메모">
            <span className="whitespace-pre-line">
              <Memo text={policy.note} />
            </span>
          </Fact>
        )}
      </Facts>

      {links.data && (
        <SheetSection
          title="보험료로 나가는 지출"
          aside={
            linked.length > 0 && (
              <button
                type="button"
                className="sb-btn-ghost -mr-2.5"
                onClick={() => onOver({ kind: "premium" })}
              >
                바꾸기
              </button>
            )
          }
        >
          {paidBy.length > 0 ? (
            <Rows>
              {paidBy.map(({ id, title, now }) => (
                <Row
                  key={id}
                  title={now?.terms.title ?? title}
                  sub={now && planCadence(now.terms)}
                  amount={now && <Amount krw={now.terms.expected_amount_krw} empty="금액 미정" />}
                  to={`/living?tab=plans&focus=${id}`}
                  chevron
                />
              ))}
            </Rows>
          ) : (
            <div className="flex items-center justify-between gap-3 py-1">
              <p className="text-[var(--text-muted)]">연결한 지출이 없어요.</p>
              {(active || links.data.items.length > 0) && (
                <button
                  type="button"
                  className="sb-btn-secondary shrink-0"
                  onClick={() => onOver({ kind: "premium" })}
                >
                  {active ? "보험료 적기" : "연결 보기"}
                </button>
              )}
            </div>
          )}
        </SheetSection>
      )}

      <PolicyClaims claims={claims.data?.items ?? []} />

      <div className="mt-5">
        <DocumentSection targetKind="policy" targetId={policy.id} title="약관과 증권" compact />
      </div>
    </BottomSheet>
  );
}

/** The last digits, and on request the whole number. */
function PolicyNumber({ policy, onAdd }: { policy: Policy; onAdd: () => void }) {
  const number = useReveal(() => loadPolicyNumber(policy.id), policy.version);
  const copy = useCopyPolicyNumber();
  return (
    <Fact label="증권번호">
      {policy.has_number ? (
        <span className="flex flex-wrap items-center justify-end gap-x-5 gap-y-2">
          <span className="break-all">
            {number.value ?? `•••• ${policyTail(policy.masked_number) ?? ""}`}
          </span>
          <button
            type="button"
            className="sb-inline-btn"
            aria-label={number.value ? "증권번호 숨기기" : "증권번호 보기"}
            disabled={number.pending}
            onClick={() => (number.value ? number.hide() : void number.show())}
          >
            {number.value ? "숨기기" : "보기"}
          </button>
          <button
            type="button"
            className="sb-inline-btn"
            aria-label="증권번호 복사"
            onClick={() => void copy(policy.id, policy.product_name, number.value)}
          >
            복사
          </button>
        </span>
      ) : (
        <button type="button" className="sb-inline-btn" onClick={onAdd}>
          번호 추가
        </button>
      )}
    </Fact>
  );
}

/** Claims made with this policy, each on the page of its case. */
function PolicyClaims({ claims }: { claims: Schema["ClaimListItem"][] }) {
  const cases = useQuery({ ...casesOptions, enabled: claims.length > 0 });
  const today = todaySeoul();
  if (claims.length === 0) return null;
  const sorted = [...claims].sort((a, b) =>
    (b.submitted_on ?? "").localeCompare(a.submitted_on ?? ""),
  );
  return (
    <SheetSection title="이 보험으로 한 청구">
      <Rows>
        {sorted.map((claim) => {
          const state = claimState(claim);
          return (
            <Row
              key={claim.id}
              title={
                cases.data?.items.find((row) => row.id === claim.case_id)?.title ?? "보험 사건"
              }
              sub={[
                claim.submitted_on && `${formatDayKo(claim.submitted_on, today)} 청구`,
                <Status key="state" tone={state.tone}>
                  {state.label}
                </Status>,
              ]}
              amount={
                claim.net_received_krw === "0" ? (
                  <Amount krw={claim.requested_krw} />
                ) : (
                  <Amount krw={claim.net_received_krw} />
                )
              }
              amountSub={claim.net_received_krw === "0" ? "청구" : "받음"}
              to={`/insurance/cases/${claim.case_id}?focus=${claim.id}`}
            />
          );
        })}
      </Rows>
    </SheetSection>
  );
}
