import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { CornerDownRight, Plus } from "lucide-react";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { DocumentSection } from "../../shared/DocumentSection";
import { formatDayKo, formatKrw, parseKrwBigInt, todaySeoul } from "../../shared/format";
import { useLinkTarget, type LinkTarget } from "../../shared/links";
import { personLabel, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { ErrorBanner, PageSkeleton } from "../../shared/Skeleton";
import {
  Amount,
  Fact,
  Facts,
  HeaderAction,
  PageHeader,
  Row,
  Rows,
  Section,
  SectionColumns,
  Status,
} from "../../shared/ui";
import { awaitsPayment, BENEFIT_KO, claimState, unpaidKrw, VISIT_KIND_KO } from "./caseLabels";
import { EditCaseSheet } from "./CaseSheets";
import { ClaimSheet, CreateClaimSheet, type Receipt } from "./ClaimSheets";
import { PayoutSheet, RecordPayoutSheet } from "./PayoutSheets";
import { policiesOptions, workspaceOptions } from "./queries";
import { ReceiptSheet } from "./ReceiptSheet";
import { AddReceiptSheet, EditVisitSheet, QuickVisitSheet } from "./VisitSheets";

type Schema = components["schemas"];
type Workspace = Schema["CaseWorkspaceResponse"];
type Visit = Schema["MedicalNodeResponse"];
type Expense = Schema["ExpenseListItem"];

/** The one sheet that is open. Records are named by id, so a sheet always shows what is stored. */
type Sheet =
  | { kind: "case" | "add-visit" | "add-claim" | "add-payout" }
  | { kind: "receipt" | "claim" | "payout"; id: string }
  | { kind: "visit" | "add-receipt"; visit: Visit };

export function CaseWorkspacePage() {
  const { id = "" } = useParams();
  return <CasePage key={id} caseId={id} />;
}

function CasePage({ caseId }: { caseId: string }) {
  const navigate = useNavigate();
  const target = useLinkTarget();
  const workspace = useQuery(workspaceOptions(caseId));
  const [sheet, setSheet] = useState<Sheet | null>(null);
  useFocusedSheet(target, workspace.isFetching ? undefined : workspace.data, setSheet);

  if (workspace.isPending) return <PageSkeleton />;
  const error = workspace.isError && (
    <ErrorBanner
      message={
        (workspace.data
          ? "이전 조회 내용을 표시하고 있어요. "
          : "사건 상세를 불러오지 못했어요. ") + errorMessageKo(workspace.error)
      }
      onRetry={() => void workspace.refetch()}
    />
  );
  if (!workspace.data)
    return (
      <>
        <PageHeader title="보험 사건" back="/insurance" />
        {error}
      </>
    );

  const { case: item, summary, nodes, claims, payouts } = workspace.data;
  const visits = orderVisits(nodes.items);
  const expenses = workspace.data.expenses.items.filter((row) => row.cash.state === "active");
  const visitOf = (expense: Expense) => nodes.items.find((node) => node.id === expense.node_id);
  const nameOf = (expense: Expense) => {
    const visit = visitOf(expense);
    return expense.provider_name || visit?.provider_name || visit?.label || "영수증";
  };
  const ofVisit = (visit: Visit) => expenses.filter((row) => row.node_id === visit.id);
  const receipts: Receipt[] = [
    ...visits.flatMap(({ visit }) => ofVisit(visit)),
    ...expenses.filter((row) => !visitOf(row)),
  ].map((row) => ({
    id: row.id,
    name: nameOf(row),
    on: row.cash.occurred_on,
    amount: row.cash.amount_krw,
  }));
  const close = () => setSheet(null);
  const openClaim = (id: string) => setSheet({ kind: "claim", id });
  const openReceipt = (id: string) => setSheet({ kind: "receipt", id });
  const openPayout = (id: string) => setSheet({ kind: "payout", id });
  const waiting = claims.items.filter(awaitsPayment);
  const openedReceipt =
    sheet?.kind === "receipt" ? expenses.find((row) => row.id === sheet.id) : undefined;

  return (
    <>
      <PageHeader
        title={item.title}
        back="/insurance"
        actions={
          <HeaderAction label={`${item.title} 수정`} onClick={() => setSheet({ kind: "case" })}>
            수정
          </HeaderAction>
        }
      />
      <CaseFacts item={item} />
      <div className="space-y-3.5">
        {error}
        <SectionColumns>
          <Burden summary={summary} />
          <Section
            title="진료와 영수증"
            aside={
              <AddButton
                label="진료와 영수증 추가"
                onClick={() => setSheet({ kind: "add-visit" })}
              />
            }
          >
            {visits.length === 0 && expenses.length === 0 ? (
              <EmptyLine>병원비와 약값을 한 번에 적을 수 있어요.</EmptyLine>
            ) : (
              <Rows label="진료와 영수증">
                {visits.map(({ visit, nested }) => {
                  const rows = ofVisit(visit);
                  if (rows.length === 0)
                    return (
                      <VisitRow
                        key={visit.id}
                        visit={visit}
                        nested={nested}
                        name={visit.provider_name || visit.label}
                        amount={null}
                        onOpen={() => setSheet({ kind: "add-receipt", visit })}
                      />
                    );
                  return rows.map((row) => (
                    <VisitRow
                      key={row.id}
                      visit={visit}
                      nested={nested}
                      name={nameOf(row)}
                      on={row.cash.occurred_on}
                      amount={row.cash.amount_krw}
                      onOpen={() => openReceipt(row.id)}
                    />
                  ));
                })}
                {expenses
                  .filter((row) => !visitOf(row))
                  .map((row) => (
                    <VisitRow
                      key={row.id}
                      name={nameOf(row)}
                      on={row.cash.occurred_on}
                      amount={row.cash.amount_krw}
                      onOpen={() => openReceipt(row.id)}
                    />
                  ))}
              </Rows>
            )}
          </Section>

          <Section
            title="보험 청구"
            aside={
              <AddButton label="보험 청구 추가" onClick={() => setSheet({ kind: "add-claim" })} />
            }
          >
            <Claims workspace={workspace.data} onOpen={openClaim} />
            <Unclaimed
              workspace={workspace.data}
              receipts={receipts}
              onClaim={() => setSheet({ kind: "add-claim" })}
            />
          </Section>

          <Section
            title="받은 보험금"
            aside={
              <AddButton
                label="받은 보험금 추가"
                onClick={() => setSheet({ kind: "add-payout" })}
              />
            }
          >
            <Payouts items={payouts.items} onOpen={openPayout} />
          </Section>
          <DocumentSection targetKind="case" targetId={caseId} title="진단서와 영수증 파일" />
        </SectionColumns>
      </div>

      {sheet?.kind === "case" && (
        <EditCaseSheet
          caseId={caseId}
          onClose={close}
          onRemoved={() => void navigate("/insurance", { replace: true })}
        />
      )}
      {sheet?.kind === "add-visit" && <QuickVisitSheet caseId={caseId} onClose={close} />}
      {sheet?.kind === "add-receipt" && (
        <AddReceiptSheet
          visit={sheet.visit}
          onClose={close}
          onEditVisit={() => setSheet({ kind: "visit", visit: sheet.visit })}
        />
      )}
      {sheet?.kind === "visit" && (
        <EditVisitSheet visit={sheet.visit} onClose={close} onRemoved={close} />
      )}
      {sheet?.kind === "receipt" && (
        <ReceiptSheet
          expenseId={sheet.id}
          item={openedReceipt}
          visit={openedReceipt && visitOf(openedReceipt)}
          onClose={close}
          onReplaced={openReceipt}
          onOpenClaim={openClaim}
          onClaim={() => setSheet({ kind: "add-claim" })}
        />
      )}
      {sheet?.kind === "add-claim" && (
        <CreateClaimSheet
          caseId={caseId}
          patientId={item.patient_member_id}
          receipts={receipts}
          claims={claims.items}
          onClose={close}
        />
      )}
      {sheet?.kind === "claim" && (
        <ClaimSheet
          caseId={caseId}
          claimId={sheet.id}
          item={claims.items.find((row) => row.id === sheet.id)}
          receipts={receipts}
          onClose={close}
          onOpenReceipt={openReceipt}
          onOpenPayout={openPayout}
        />
      )}
      {sheet?.kind === "add-payout" && (
        <RecordPayoutSheet
          caseId={caseId}
          claim={waiting.length === 1 ? waiting[0] : undefined}
          onClose={close}
        />
      )}
      {sheet?.kind === "payout" && (
        <PayoutSheet
          payoutId={sheet.id}
          caseId={caseId}
          onClose={close}
          onReplaced={openPayout}
          onOpenClaim={openClaim}
        />
      )}
    </>
  );
}

/** Opens what a link points at: a claim, a receipt, a visit or a deposit of this case. */
function useFocusedSheet(
  target: LinkTarget | null,
  workspace: Workspace | undefined,
  open: (next: Sheet) => void,
) {
  const handled = useRef<LinkTarget | null>(null);
  useEffect(() => {
    if (!target || !workspace || handled.current === target) return;
    handled.current = target;
    const { id } = target;
    const { claims, expenses, nodes, payouts } = workspace;
    if (claims.items.some((row) => row.id === id)) return open({ kind: "claim", id });
    if (expenses.items.some((row) => row.id === id)) return open({ kind: "receipt", id });
    if (payouts.items.some((row) => row.id === id)) return open({ kind: "payout", id });
    const visit = nodes.items.find((row) => row.id === id);
    if (visit) {
      const receipt = expenses.items.find((row) => row.node_id === id);
      return open(receipt ? { kind: "receipt", id: receipt.id } : { kind: "add-receipt", visit });
    }
    // A share of a deposit is only known by asking. An address that fits nothing opens nothing.
    apiCall(() =>
      apiClient.GET("/api/v1/insurance/payout-allocations/{allocation_id}", {
        params: { path: { allocation_id: id } },
      }),
    )
      .then((share) => {
        if (share.case_id === workspace.case.id) open({ kind: "payout", id: share.payout_id });
      })
      .catch(() => undefined);
  }, [target, workspace, open]);
}

/** Newest visit first, each followed by the pharmacies that belong to it. */
function orderVisits(nodes: Visit[]): Array<{ visit: Visit; nested: boolean }> {
  const known = new Set(nodes.map((node) => node.id));
  const isTop = (node: Visit) => !node.parent_id || !known.has(node.parent_id);
  const newest = (a: Visit, b: Visit) =>
    (b.start_on ?? "").localeCompare(a.start_on ?? "") ||
    b.created_at.localeCompare(a.created_at) ||
    b.sort_order - a.sort_order;
  const below = (parent: Visit): Visit[] =>
    nodes
      .filter((node) => node.parent_id === parent.id)
      .sort((a, b) => a.sort_order - b.sort_order)
      .flatMap((node) => [node, ...below(node)]);
  return nodes
    .filter(isTop)
    .sort(newest)
    .flatMap((visit) => [
      { visit, nested: false },
      ...below(visit).map((node) => ({ visit: node, nested: true })),
    ]);
}

function CaseFacts({ item }: { item: Schema["CaseResponse"] }) {
  const { data: people } = useHouseholdPeople();
  const today = todaySeoul();
  return (
    <div className="flex flex-wrap gap-x-2.5 pb-3 text-xs text-[var(--text-muted)]">
      <Link
        to={`/insurance?tab=policies&who=${item.patient_member_id}`}
        aria-label={`${personLabel(people, item.patient_member_id, "individual")} 보험 보기`}
        // The page header covers the space above, so the touch area grows downwards.
        className="sb-inline-btn after:-bottom-6.5"
      >
        {personLabel(people, item.patient_member_id, "individual")}
      </Link>
      <span>
        {formatDayKo(item.start_on, today)}
        {item.end_on ? `부터 ${formatDayKo(item.end_on, today)}까지` : " 시작"}
      </span>
      {item.financial_state === "settled" && <span>정산 끝남</span>}
      {item.diagnosis_note && <span>{item.diagnosis_note}</span>}
    </div>
  );
}

/** What the family paid itself, and how it adds up. */
function Burden({ summary }: { summary: Schema["CaseSummaryResponse"] }) {
  const burden = parseKrwBigInt(summary.net_burden_krw);
  const paid = parseKrwBigInt(summary.net_medical_krw);
  const received = parseKrwBigInt(summary.net_received_krw);
  const kinds = summary.benefits.filter((row) => row.net_received_krw !== "0");
  return (
    <Section title={burden < 0n ? "보험금으로 더 받은 돈" : "우리 집이 부담한 돈"} className="pb-3">
      <p className="mt-0.5 text-2xl font-bold tracking-tight tabular-nums">
        {formatKrw(burden < 0n ? -burden : burden)}
      </p>
      <Facts>
        <Fact label="낸 병원비와 약값">{formatKrw(summary.medical_paid_krw)}</Fact>
        {summary.medical_refunded_krw !== "0" && (
          <Fact label="환불받은 돈">{formatKrw(summary.medical_refunded_krw)}</Fact>
        )}
        <Fact label="받은 보험금">
          {formatKrw(summary.insurance_received_krw)}
          {kinds.length > 1 && (
            <span className="block text-xs font-normal text-[var(--text-muted)]">
              {kinds
                .map((row) => `${BENEFIT_KO[row.benefit_type]} ${formatKrw(row.net_received_krw)}`)
                .join(", ")}
            </span>
          )}
        </Fact>
        {summary.insurance_returned_krw !== "0" && (
          <Fact label="보험사에 돌려준 돈">{formatKrw(summary.insurance_returned_krw)}</Fact>
        )}
      </Facts>
      {paid > 0n && received > 0n && (
        <p className="sb-hint">
          낸 돈의 {String((received * 100n + paid / 2n) / paid)}%를 보험금으로 받았어요.
        </p>
      )}
    </Section>
  );
}

function VisitRow({
  visit,
  nested = false,
  name,
  on,
  amount,
  onOpen,
}: {
  visit?: Visit;
  /** Belongs to the visit above it, as a pharmacy does. */
  nested?: boolean;
  name: string;
  on?: string | null;
  amount: string | null;
  onOpen: () => void;
}) {
  const day = on ?? visit?.start_on;
  return (
    <Row
      lead={
        nested && (
          <CornerDownRight aria-hidden className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
        )
      }
      title={name}
      sub={[
        day && formatDayKo(day),
        visit && VISIT_KIND_KO[visit.kind],
        visit?.note && <span className="line-clamp-1">{visit.note}</span>,
      ]}
      amount={<Amount krw={amount} empty="영수증 적기" />}
      onOpen={onOpen}
    />
  );
}

function Claims({ workspace, onOpen }: { workspace: Workspace; onOpen: (id: string) => void }) {
  const claims = workspace.claims.items;
  const policies = useQuery({ ...policiesOptions, enabled: claims.length > 0 });
  const today = todaySeoul();
  if (claims.length === 0) return null;
  const sorted = [...claims].sort((a, b) =>
    (b.submitted_on ?? "").localeCompare(a.submitted_on ?? ""),
  );
  return (
    <Rows label="보험 청구">
      {sorted.map((claim) => {
        const state = claimState(claim);
        const unpaid = unpaidKrw(claim);
        const received = claim.net_received_krw !== "0";
        return (
          <Row
            key={claim.id}
            title={
              policies.data?.items.find((row) => row.id === claim.policy_id)?.product_name ??
              "보험 청구"
            }
            sub={[
              claim.submitted_on && `${formatDayKo(claim.submitted_on, today)} 청구`,
              <Status key="state" tone={state.tone}>
                {state.label}
              </Status>,
              unpaid > 0n && (
                <Status key="unpaid" tone="warning">
                  {formatKrw(unpaid)} 덜 받음
                </Status>
              ),
              claim.claim_state === "documents_required" && claim.decision_note,
            ]}
            amount={<Amount krw={received ? claim.net_received_krw : claim.requested_krw} />}
            amountSub={received ? "받음" : claim.requested_krw != null && "청구"}
            onOpen={() => onOpen(claim.id)}
          />
        );
      })}
    </Rows>
  );
}

/**
 * Offers to claim what surely has not been claimed. The page knows how many receipts each claim
 * holds but not which, so it stays silent when the numbers leave room for doubt.
 */
function Unclaimed({
  workspace,
  receipts,
  onClaim,
}: {
  workspace: Workspace;
  receipts: Receipt[];
  onClaim: () => void;
}) {
  const { case: item, claims, summary } = workspace;
  const claimed = claims.items
    .filter((claim) => claim.claim_state !== "withdrawn")
    .reduce((count, claim) => count + claim.expense_count, 0);
  if (claims.items.length === 0 && receipts.length === 0)
    return <EmptyLine>영수증을 적으면 골라서 청구를 적을 수 있어요.</EmptyLine>;
  const left = receipts.length - claimed;
  if (left <= 0 || item.financial_state === "settled" || summary.net_medical_krw === "0")
    return claims.items.length === 0 ? <EmptyLine>적은 청구가 없어요.</EmptyLine> : null;
  return (
    <div
      className={`flex items-center justify-between gap-3 py-2.5 ${
        claims.items.length > 0 ? "border-t border-[var(--border)]" : ""
      }`}
    >
      <p className="text-[var(--text-secondary)]">
        {claimed === 0
          ? `청구하지 않은 영수증이 ${left}건 있어요.`
          : "청구하지 않은 영수증이 있어요."}
      </p>
      <button type="button" className="sb-btn-secondary shrink-0" onClick={onClaim}>
        청구하기
      </button>
    </div>
  );
}

function Payouts({
  items,
  onOpen,
}: {
  items: Schema["PayoutListItem"][];
  onOpen: (id: string) => void;
}) {
  const today = todaySeoul();
  if (items.length === 0) return <EmptyLine>아직 받은 보험금이 없어요.</EmptyLine>;
  return (
    <Rows label="받은 보험금">
      {items.map((payout) => {
        const shared = payout.allocation_count > 1;
        const here =
          payout.case_amount_krw ?? (payout.allocation_count === 1 ? payout.cash.amount_krw : null);
        return (
          <Row
            key={payout.id}
            title={payout.insurer_note || "보험금"}
            sub={[
              payout.cash.occurred_on && formatDayKo(payout.cash.occurred_on, today),
              shared && here !== payout.cash.amount_krw && (
                <span key="whole">입금 {formatKrw(payout.cash.amount_krw)} 중</span>
              ),
            ]}
            amount={<Amount krw={here} empty="열어서 확인" />}
            onOpen={() => onOpen(payout.id)}
          />
        );
      })}
    </Rows>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="sb-btn-ghost -my-2 -mr-2.5 text-[var(--accent-text)]"
    >
      <Plus className="h-4.5 w-4.5" />
      추가
    </button>
  );
}

function EmptyLine({ children }: { children: string }) {
  return <p className="py-3 text-[var(--text-muted)]">{children}</p>;
}
