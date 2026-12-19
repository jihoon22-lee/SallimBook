import { useParams, useNavigate, Link } from "react-router";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import { useHouseholdPeople, personLabel } from "../../shared/OwnerFilterBar";
import { useState, useMemo } from "react";
import { type components } from "@sallimbook/api-client";
import { type ReverseTarget, RecordPayoutSheet, ReversePaymentSheet } from "./InsurancePayments";
import { loadWorkspace } from "./workspace";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { invalidateInsurance } from "../../shared/invalidations";
import { PageSkeleton, ErrorBanner, Badge } from "../../shared/Skeleton";
import { parseKrwBigInt, formatDateKo, formatKrw, addKrw } from "../../shared/format";
import {
  ArrowLeft,
  Pencil,
  Sparkles,
  Plus,
  Receipt,
  Pill,
  Building2,
  FileCheck2,
  CheckCircle2,
} from "lucide-react";
import { VISIT_KIND_KO, CLAIM_STATE_KO } from "./caseLabels";
import { DocumentSection } from "../../shared/DocumentSection";
import { EditCaseSheet } from "./EditCaseSheet";
import { QuickVisitSheet, EditNodeSheet, EditExpenseSheet } from "./VisitSheets";
import { CreateClaimSheet, EditClaimSheet } from "./ClaimSheets";
import { EditPayoutSheet } from "./EditPayoutSheet";

export function CaseWorkspacePage() {
  const { id: caseId = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();

  const [quickVisitOpen, setQuickVisitOpen] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);
  const [editingCase, setEditingCase] = useState<components["schemas"]["CaseResponse"] | null>(
    null,
  );
  const [editingNode, setEditingNode] = useState<
    components["schemas"]["MedicalNodeResponse"] | null
  >(null);
  const [editingExpense, setEditingExpense] = useState<
    components["schemas"]["ExpenseListItem"] | null
  >(null);
  const [editingClaim, setEditingClaim] = useState<components["schemas"]["ClaimListItem"] | null>(
    null,
  );
  const [payoutClaim, setPayoutClaim] = useState<components["schemas"]["ClaimListItem"] | null>(
    null,
  );
  const [editingPayout, setEditingPayout] = useState<
    components["schemas"]["PayoutListItem"] | null
  >(null);

  const [directOpen, setDirectOpen] = useState(false);
  const [reverse, setReverse] = useState<ReverseTarget | null>(null);
  const workspace = useQuery({
    queryKey: ["insurance", "workspace", caseId],
    enabled: !!caseId,
    queryFn: () => loadWorkspace(caseId),
    retry: false,
  });

  const policiesQuery = useQuery({
    queryKey: ["insurance", "policies"],
    enabled: claimOpen || directOpen || !!payoutClaim || !!workspace.data?.claims.items.length,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/policies", {
            params: { query: { cursor, limit: 100 } },
          }),
        ),
      ),
  });

  const invalidateCase = (extra?: readonly (readonly unknown[])[]) => {
    void invalidateInsurance(qc, extra);
  };

  const expenses = useMemo(
    () => (workspace.data?.expenses.items ?? []).filter((e) => e.cash.state === "active"),
    [workspace.data?.expenses.items],
  );

  const expensesByNodeId = useMemo(() => {
    const map = new Map<string, typeof expenses>();
    for (const expense of expenses) {
      if (!expense.node_id) continue;
      const bucket = map.get(expense.node_id);
      if (bucket) bucket.push(expense);
      else map.set(expense.node_id, [expense]);
    }
    return map;
  }, [expenses]);

  if (workspace.isPending) return <PageSkeleton />;
  const loadError = workspace.isError ? (
    <ErrorBanner
      message={
        (workspace.data
          ? "이전 조회 내용을 표시하고 있어요. "
          : "사건 상세를 불러오지 못했어요. ") + errorMessageKo(workspace.error)
      }
      onRetry={() => void workspace.refetch()}
    />
  ) : null;
  if (!workspace.data) return loadError;
  const { case: icase, summary } = workspace.data;
  const nodes = workspace.data.nodes.items;
  const claims = workspace.data.claims.items;
  const payouts = workspace.data.payouts.items;
  const outstanding = claims.filter(
    (c) =>
      c.claim_state !== "withdrawn" &&
      c.claim_state !== "closed" &&
      c.decided_krw != null &&
      parseKrwBigInt(c.decided_krw) > parseKrwBigInt(c.net_received_krw),
  );
  const unpaid = outstanding.reduce(
    (sum, c) => sum + parseKrwBigInt(c.decided_krw) - parseKrwBigInt(c.net_received_krw),
    0n,
  );
  const policies = policiesQuery.data?.items ?? [];
  const policyById = new Map(policies.map((p) => [p.id, p]));

  const netMedBig = parseKrwBigInt(summary.net_medical_krw);
  const netRecBig = parseKrwBigInt(summary.net_received_krw);
  const recoveryPct =
    netMedBig > 0n
      ? ((netRecBig * 100n + netMedBig / 2n) / netMedBig).toString() + "%"
      : "산정 불가";

  return (
    <div className="space-y-5">
      {loadError}
      {policiesQuery.isError && (
        <ErrorBanner
          message={"보험계약을 불러오지 못했어요. " + errorMessageKo(policiesQuery.error)}
          onRetry={() => void policiesQuery.refetch()}
        />
      )}
      {/* Header */}
      <div className="space-y-2">
        <Link
          to="/insurance"
          className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> 보험 사건 목록
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="accent">
                {personLabel(people, icase.patient_member_id, "individual")}
              </Badge>
              <Badge tone="neutral">시작 {formatDateKo(icase.start_on)}</Badge>
            </div>
            <h1 className="mt-1.5 text-2xl font-extrabold tracking-tight text-[var(--text)]">
              {icase.title}
            </h1>
            {icase.diagnosis_note && (
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">{icase.diagnosis_note}</p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setEditingCase(icase)}
              className="sb-btn-secondary !min-h-10 text-xs"
            >
              <Pencil className="h-3.5 w-3.5" />
              사건 수정
            </button>
            <button
              type="button"
              onClick={() => setQuickVisitOpen(true)}
              className="sb-btn-primary !min-h-10 text-xs"
            >
              <Sparkles className="h-4 w-4" />
              진료 + 약국 한 번에 추가
            </button>
            <button
              type="button"
              onClick={() => setClaimOpen(true)}
              className="sb-btn-secondary !min-h-10 text-xs"
            >
              <Plus className="h-4 w-4" />
              보험 청구 등록
            </button>
          </div>
        </div>
      </div>

      {/* KPI Summary Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="sb-card p-4">
          <p className="text-xs text-[var(--text-muted)]">순 의료비 지출</p>
          <p className="mt-1 text-lg font-extrabold text-[var(--text)] tabular-nums">
            {formatKrw(summary.net_medical_krw)}
          </p>
        </div>
        <div className="sb-card p-4">
          <p className="text-xs text-[var(--text-muted)]">실제 수령 보험금</p>
          <p className="mt-1 text-lg font-extrabold text-[var(--positive)] tabular-nums">
            {formatKrw(summary.net_received_krw)}
          </p>
        </div>
        <div className="sb-card p-4">
          <p className="text-xs text-[var(--text-muted)]">최종 본인부담</p>
          <p className="mt-1 text-lg font-extrabold text-[var(--accent-text)] tabular-nums">
            {formatKrw(summary.net_burden_krw)}
          </p>
        </div>
        <div className="sb-card p-4">
          <p className="text-xs text-[var(--text-muted)]">보험 회수율</p>
          <p className="mt-1 text-lg font-extrabold text-[var(--text)] tabular-nums">
            {recoveryPct}
          </p>
        </div>
      </div>

      <details className="sb-card p-4 text-sm">
        <summary className="cursor-pointer font-semibold">
          정산 근거 · 환불 {formatKrw(summary.medical_refunded_krw)} · 보험사 반환{" "}
          {formatKrw(summary.insurance_returned_krw)}
        </summary>
        <p className="mt-2 text-xs">
          의료비 {formatKrw(summary.medical_paid_krw)}에서 환불액을 빼고, 사건별 순수령액을
          차감해요. 보험금은 입금일에 한 번만 수입에 반영해요.
        </p>
        {summary.benefits.map((row) => (
          <p key={row.benefit_type} className="mt-1 text-xs">
            {{ reimbursement: "실손", fixed: "정액", other: "기타" }[row.benefit_type]} 수령{" "}
            {formatKrw(row.received_krw)} · 반환 {formatKrw(row.returned_krw)} · 순수령{" "}
            {formatKrw(row.net_received_krw)}
          </p>
        ))}
      </details>
      {/* Visit Tree & Expenses */}
      <section className="sb-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Receipt className="h-4.5 w-4.5 text-[var(--accent)]" />
            <h2 className="text-base font-bold text-[var(--text)]">
              진료·약국 내역 ({expenses.length}건)
            </h2>
          </div>
        </div>

        {nodes.length === 0 && expenses.length === 0 ? (
          <p className="py-5 text-center text-sm text-[var(--text-muted)]">
            상단의 &ldquo;진료 + 약국 한 번에 추가&rdquo;를 눌러 병원비와 약제비를 빠르게 기록해
            보세요.
          </p>
        ) : (
          <div className="space-y-2.5">
            {nodes.map((node) => {
              const nodeExpenses = expensesByNodeId.get(node.id) ?? [];
              const isPharmacy = node.kind === "prescription" || node.kind === "pharmacy";
              return (
                <div
                  key={node.id}
                  className={`rounded-2xl border border-[var(--border)] p-3.5 space-y-2 ${
                    isPharmacy ? "ml-5 bg-[var(--surface-subtle)]/50" : "bg-[var(--surface)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {isPharmacy ? (
                        <Pill className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                      ) : (
                        <Building2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-[var(--text)]">
                          {node.provider_name || node.label}
                        </p>
                        <p className="text-xs text-[var(--text-muted)]">
                          {VISIT_KIND_KO[node.kind] ?? (isPharmacy ? "약국" : "병원 진료")} ·{" "}
                          {formatDateKo(node.start_on)}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="text-sm font-extrabold text-[var(--text)] tabular-nums">
                        {formatKrw(addKrw(nodeExpenses.map((e) => e.cash.amount_krw)))}
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditingNode(node)}
                        aria-label={`${node.provider_name || node.label} 수정`}
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {nodeExpenses.length > 0 && (
                    <div className="divide-y divide-[var(--border)]/60 rounded-xl bg-[var(--surface-subtle)]/70 px-3">
                      {nodeExpenses.map((ex) => (
                        <div
                          key={ex.id}
                          className="flex items-center justify-between gap-2 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-[var(--text)]">
                              {formatDateKo(ex.cash.occurred_on)}
                              {ex.cash.note ? ` · ${ex.cash.note}` : ""}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="font-bold text-[var(--text)] tabular-nums">
                              {formatKrw(ex.cash.amount_krw)}
                            </span>
                            <button
                              type="button"
                              className="sb-btn-ghost !min-h-8 !px-1 text-xs"
                              onClick={() => setReverse({ kind: "refund", item: ex })}
                            >
                              환불
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingExpense(ex)}
                              aria-label="의료비 정정·취소"
                              className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Claims & 1-Step Payout */}
      <section className="sb-card p-5 space-y-3">
        <div className="flex items-center gap-2">
          <FileCheck2 className="h-4.5 w-4.5 text-[var(--accent)]" />
          <h2 className="text-base font-bold text-[var(--text)]">
            보험 청구 및 수령 ({claims.length}건)
          </h2>
        </div>

        <button
          type="button"
          className="sb-btn-secondary text-xs"
          onClick={() => setDirectOpen(true)}
        >
          청구 없이 보험금 수령
        </button>
        {outstanding.length > 0 && (
          <p className="text-xs text-[var(--text-secondary)]">
            결정액보다 순수령액이 적은 청구 {outstanding.length}건 · 확인할 차액 {formatKrw(unpaid)}
            . 실제 지급 및 반환 내역을 확인해 주세요.
          </p>
        )}
        {claims.length === 0 ? (
          <p className="py-5 text-center text-sm text-[var(--text-muted)]">
            진료비 기록을 묶어서 보험 청구를 등록하면 청구 금액이 자동으로 합산돼요.
          </p>
        ) : (
          <div className="space-y-3">
            {claims.map((claim) => {
              const st = CLAIM_STATE_KO[claim.claim_state] ?? {
                label: claim.claim_state,
                tone: "neutral" as const,
              };
              const pol = policyById.get(claim.policy_id);
              return (
                <div
                  key={claim.id}
                  className="rounded-2xl border border-[var(--border)] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={st.tone}>{st.label}</Badge>
                        {pol && (
                          <Badge tone="neutral">
                            {pol.insurer} · {pol.product_name}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1.5 text-sm font-bold text-[var(--text)] tabular-nums">
                        청구 {formatKrw(claim.requested_krw)} · 수령{" "}
                        <span className="text-[var(--positive)]">
                          {formatKrw(claim.net_received_krw)}
                        </span>
                      </p>
                      {claim.submitted_on && (
                        <p className="text-xs text-[var(--text-muted)]">
                          청구일 {formatDateKo(claim.submitted_on)}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingClaim(claim)}
                        aria-label="청구 상태·금액 수정"
                        className="sb-btn-secondary !min-h-9 !px-2.5 text-xs"
                      >
                        <Pencil className="h-3.5 w-3.5" /> 수정
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayoutClaim(claim)}
                        className="sb-btn-primary !min-h-9 !px-3 text-xs"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        보험금 수령 기록
                      </button>
                    </div>
                  </div>

                  {claim.expense_count > 0 && (
                    <div className="rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                      연결된 진료·약국 영수증{" "}
                      <strong className="text-[var(--text)]">{claim.expense_count}건</strong>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {payouts.length > 0 && (
          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <h3 className="text-xs font-bold text-[var(--text-secondary)]">
              이 사건 수령 보험금 ({payouts.length}건)
            </h3>
            <div className="divide-y divide-[var(--border)]/70 rounded-xl border border-[var(--border)]">
              {payouts.map((po) => (
                <div key={po.id} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[var(--text)]">
                      {po.insurer_note || "보험금 수령"}
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      {formatDateKo(po.cash.occurred_on)}
                      {po.allocation_count > 1 && <> · 원입금 {formatKrw(po.cash.amount_krw)}</>}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="text-sm font-bold text-[var(--positive)] tabular-nums">
                      {po.case_amount_krw != null
                        ? "+" + formatKrw(po.case_amount_krw)
                        : po.allocation_count === 1
                          ? "+" + formatKrw(po.cash.amount_krw)
                          : "배분액 확인 필요"}
                    </span>
                    <button
                      type="button"
                      className="sb-btn-ghost !min-h-8 !px-1 text-xs"
                      onClick={() => setReverse({ kind: "return", item: po })}
                    >
                      반환
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingPayout(po)}
                      aria-label="수령 보험금 정정·취소"
                      className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Case Attachments (50MB PDF / Images, NO card-photo checkbox) */}
      <DocumentSection targetKind="case" targetId={caseId} title="진단서·영수증 첨부 서류" />

      <EditCaseSheet
        item={editingCase}
        onClose={() => setEditingCase(null)}
        onSaved={(deleted) => {
          setEditingCase(null);
          if (deleted) navigate("/insurance", { replace: true });
          invalidateCase();
        }}
      />

      {/* Quick Visit + Pharmacy Sheet */}
      <QuickVisitSheet
        open={quickVisitOpen}
        caseId={caseId}
        onClose={() => setQuickVisitOpen(false)}
        onSaved={() => {
          setQuickVisitOpen(false);
          toast("진료·약국 기록을 한 번에 저장했어요.");
          invalidateCase();
        }}
      />

      {/* Create Claim Sheet with Auto-Summed Expenses */}
      <CreateClaimSheet
        open={claimOpen}
        caseId={caseId}
        policies={policies}
        expenses={expenses}
        onClose={() => setClaimOpen(false)}
        onSaved={() => {
          setClaimOpen(false);
          toast("보험 청구를 등록했어요.");
          invalidateCase();
        }}
      />

      {/* Edit Node Sheet */}
      <EditNodeSheet
        caseId={caseId}
        node={editingNode}
        onClose={() => setEditingNode(null)}
        onSaved={() => {
          setEditingNode(null);
          invalidateCase();
        }}
      />

      {/* Edit/Void Medical Expense Sheet */}
      <EditExpenseSheet
        expense={editingExpense}
        onClose={() => setEditingExpense(null)}
        onSaved={() => {
          setEditingExpense(null);
          invalidateCase();
        }}
      />

      {/* Edit Claim Sheet */}
      <EditClaimSheet
        claim={editingClaim}
        onClose={() => setEditingClaim(null)}
        onSaved={() => {
          setEditingClaim(null);
          invalidateCase();
        }}
      />

      {/* Direct 1-Step Payout Sheet */}
      {(directOpen || payoutClaim) && (
        <RecordPayoutSheet
          claim={payoutClaim}
          caseId={caseId}
          policies={policies}
          claims={claims}
          onClose={() => {
            setPayoutClaim(null);
            setDirectOpen(false);
          }}
          onSaved={() => {
            setPayoutClaim(null);
            setDirectOpen(false);
            toast("보험금 수령을 기록했어요.");
            invalidateCase();
          }}
        />
      )}
      {reverse && (
        <ReversePaymentSheet
          target={reverse}
          caseId={caseId}
          onClose={() => setReverse(null)}
          onSaved={() => {
            setReverse(null);
            invalidateCase();
          }}
        />
      )}

      {/* Edit/Void Payout Sheet */}
      <EditPayoutSheet
        payout={editingPayout}
        onClose={() => setEditingPayout(null)}
        onSaved={() => {
          setEditingPayout(null);
          invalidateCase([["income"]]);
        }}
      />
    </div>
  );
}
