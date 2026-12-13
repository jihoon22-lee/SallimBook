import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  FileCheck2,
  Pencil,
  Pill,
  Plus,
  Receipt,
  Sparkles,
  Trash2,
} from "lucide-react";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import {
  addKrw,
  formatDateKo,
  formatKrw,
  formatKrwInputDisplay,
  parseKrwBigInt,
  sanitizeKrwInput,
  todaySeoul,
} from "../../shared/format";
import { personLabel, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { BottomSheet } from "../../shared/BottomSheet";
import { DocumentSection } from "../../shared/DocumentSection";
import { invalidateInsurance } from "../../shared/invalidations";
import { Badge, ErrorBanner, PageSkeleton } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { EditCaseSheet } from "./InsurancePage";

type ClaimStateValue = components["schemas"]["ClaimCreate"]["claim_state"];
type VisitKindValue = NonNullable<components["schemas"]["QuickVisitInput"]["visit_kind"]>;

const VISIT_KIND_KO: Record<string, string> = {
  outpatient: "통원 진료",
  inpatient: "입원",
  surgery: "수술",
  follow_up: "재진",
  pharmacy: "약국",
  prescription: "처방·약국",
  group: "묶음",
};

const CLAIM_STATE_KO: Record<
  string,
  { label: string; tone: "neutral" | "accent" | "positive" | "warning" | "danger" }
> = {
  draft: { label: "작성 중", tone: "neutral" },
  submitted: { label: "접수됨", tone: "accent" },
  documents_required: { label: "서류 보완 필요", tone: "danger" },
  reviewing: { label: "심사 중", tone: "warning" },
  decided: { label: "지급 결정", tone: "positive" },
  closed: { label: "종결", tone: "positive" },
  withdrawn: { label: "취하", tone: "neutral" },
};

export function CaseWorkspacePage() {
  const { id: caseId = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();

  const [quickVisitOpen, setQuickVisitOpen] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);
  const [editCaseOpen, setEditCaseOpen] = useState(false);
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

  const caseQuery = useQuery({
    queryKey: ["insurance", "case", caseId],
    enabled: Boolean(caseId),
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/cases/{case_id}", {
          params: { path: { case_id: caseId } },
        }),
      ),
  });

  const summaryQuery = useQuery({
    queryKey: ["insurance", "case-summary", caseId],
    enabled: Boolean(caseId),
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/cases/{case_id}/summary", {
          params: { path: { case_id: caseId } },
        }),
      ),
  });

  const nodesQuery = useQuery({
    queryKey: ["insurance", "case-nodes", caseId],
    enabled: Boolean(caseId),
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/cases/{case_id}/nodes", {
          params: { path: { case_id: caseId }, query: { limit: 100 } },
        }),
      ),
  });

  const expensesQuery = useQuery({
    queryKey: ["insurance", "case-expenses", caseId],
    enabled: Boolean(caseId),
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/medical-expenses", {
          params: { query: { case_id: caseId, limit: 100 } },
        }),
      ),
  });

  const claimsQuery = useQuery({
    queryKey: ["insurance", "case-claims", caseId],
    enabled: Boolean(caseId),
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/claims", {
          params: { query: { case_id: caseId, limit: 100 } },
        }),
      ),
  });

  const policiesQuery = useQuery({
    queryKey: ["insurance", "policies"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/policies", {
          params: { query: { limit: 100 } },
        }),
      ),
  });

  const payoutsQuery = useQuery({
    queryKey: ["insurance", "case-payouts", caseId],
    enabled: Boolean(caseId),
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/payouts", {
          params: { query: { case_id: caseId, state: "active", limit: 100 } },
        }),
      ),
  });

  const invalidateCase = (extra?: readonly (readonly unknown[])[]) => {
    void invalidateInsurance(qc, extra);
  };

  const expenses = useMemo(
    () => (expensesQuery.data?.items ?? []).filter((e) => e.cash.state === "active"),
    [expensesQuery.data?.items],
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

  if (caseQuery.isLoading || summaryQuery.isLoading) return <PageSkeleton />;
  if (caseQuery.isError || summaryQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(caseQuery.error ?? summaryQuery.error)}
        onRetry={() => {
          void caseQuery.refetch();
          void summaryQuery.refetch();
        }}
      />
    );
  }

  const icase = caseQuery.data;
  const summary = summaryQuery.data;
  if (!icase || !summary) return null;

  const nodes = nodesQuery.data?.items ?? [];
  const claims = claimsQuery.data?.items ?? [];
  const payouts = payoutsQuery.data?.items ?? [];
  const policies = policiesQuery.data?.items ?? [];
  const policyById = new Map(policies.map((p) => [p.id, p]));

  const netMedBig = parseKrwBigInt(summary.net_medical_krw);
  const netRecBig = parseKrwBigInt(summary.net_received_krw);
  const recoveryPct =
    netMedBig > 0n ? Math.round((Number(netRecBig) / Number(netMedBig)) * 100) : 0;

  return (
    <div className="space-y-5">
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
              onClick={() => setEditCaseOpen(true)}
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
            {recoveryPct}%
          </p>
        </div>
      </div>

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
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="text-sm font-bold text-[var(--positive)] tabular-nums">
                      +{formatKrw(po.cash.amount_krw)}
                    </span>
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
        item={editCaseOpen ? icase : null}
        onClose={() => setEditCaseOpen(false)}
        onSaved={() => {
          setEditCaseOpen(false);
          invalidateCase();
          void caseQuery.refetch().then((res) => {
            if (res.isError) navigate("/insurance", { replace: true });
          });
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
      <RecordPayoutSheet
        claim={payoutClaim}
        onClose={() => setPayoutClaim(null)}
        onSaved={() => {
          setPayoutClaim(null);
          toast("보험금 수령을 기록했어요.");
          invalidateCase([["income"]]);
        }}
      />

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

function QuickVisitSheet({
  open,
  caseId,
  onClose,
  onSaved,
}: {
  open: boolean;
  caseId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [visitKind, setVisitKind] = useState<VisitKindValue>("outpatient");
  const [occurredOn, setOccurredOn] = useState(() => todaySeoul());
  const [hospitalName, setHospitalName] = useState("");
  const [hospitalAmount, setHospitalAmount] = useState("");
  const [pharmacyName, setPharmacyName] = useState("");
  const [pharmacyAmount, setPharmacyAmount] = useState("");
  const [note, setNote] = useState("");

  const mutation = useMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/cases/{case_id}/quick-visit", {
          params: {
            path: { case_id: caseId },
            header: { "Idempotency-Key": newIdempotencyKey() },
          },
          body: {
            occurred_on: occurredOn,
            visit_kind: visitKind,
            hospital_name: hospitalName.trim(),
            hospital_amount_krw: sanitizeKrwInput(hospitalAmount) || null,
            pharmacy_name: pharmacyName.trim() || null,
            pharmacy_amount_krw: sanitizeKrwInput(pharmacyAmount) || null,
            note: note.trim() || null,
          },
        }),
      ),
    onSuccess: () => {
      setVisitKind("outpatient");
      setHospitalName("");
      setHospitalAmount("");
      setPharmacyName("");
      setPharmacyAmount("");
      setNote("");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="진료 + 약국 한 번에 추가"
      subtitle="병원과 처방 약국 비용을 한 화면에서 동시에 기록해요."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="qv-kind" className="text-xs font-semibold text-[var(--text-secondary)]">
              진료 유형
            </label>
            <select
              id="qv-kind"
              value={visitKind}
              onChange={(e) => setVisitKind(e.target.value as VisitKindValue)}
              className="sb-input"
            >
              <option value="outpatient">통원 진료</option>
              <option value="inpatient">입원</option>
              <option value="surgery">수술</option>
              <option value="follow_up">재진</option>
              <option value="pharmacy">약국 단독</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="qv-date" className="text-xs font-semibold text-[var(--text-secondary)]">
              방문일 *
            </label>
            <input
              id="qv-date"
              type="date"
              required
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="qv-hosp" className="text-xs font-semibold text-[var(--text-secondary)]">
              병원 이름 *
            </label>
            <input
              id="qv-hosp"
              required
              value={hospitalName}
              onChange={(e) => setHospitalName(e.target.value)}
              placeholder="예: 연세정형외과"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="qv-hamt" className="text-xs font-semibold text-[var(--text-secondary)]">
              병원비 (원)
            </label>
            <input
              id="qv-hamt"
              inputMode="numeric"
              value={formatKrwInputDisplay(hospitalAmount)}
              onChange={(e) => setHospitalAmount(sanitizeKrwInput(e.target.value))}
              placeholder="45,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="qv-pharm"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              약국 이름 (선택)
            </label>
            <input
              id="qv-pharm"
              value={pharmacyName}
              onChange={(e) => setPharmacyName(e.target.value)}
              placeholder="예: 온누리약국"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="qv-pamt" className="text-xs font-semibold text-[var(--text-secondary)]">
              약제비 (원)
            </label>
            <input
              id="qv-pamt"
              inputMode="numeric"
              value={formatKrwInputDisplay(pharmacyAmount)}
              onChange={(e) => setPharmacyAmount(sanitizeKrwInput(e.target.value))}
              placeholder="12,500"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="qv-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="qv-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="물리치료, 처방약 3일분 등"
            className="sb-input"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "한 번에 저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function CreateClaimSheet({
  open,
  caseId,
  policies,
  expenses,
  onClose,
  onSaved,
}: {
  open: boolean;
  caseId: string;
  policies: components["schemas"]["PolicyResponse"][];
  expenses: components["schemas"]["ExpenseListItem"][];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [policyId, setPolicyId] = useState(policies[0]?.id ?? "");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [submittedOn, setSubmittedOn] = useState(() => todaySeoul());

  const resolvedPolicyId = policyId || policies[0]?.id || "";

  const autoSumKrw = useMemo(() => {
    const chosen = expenses.filter((e) => selectedIds.includes(e.id));
    return addKrw(chosen.map((e) => e.cash.amount_krw));
  }, [expenses, selectedIds]);

  const mutation = useMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/claims", {
          body: {
            case_id: caseId,
            policy_id: resolvedPolicyId,
            expense_ids: selectedIds,
            requested_krw: parseKrwBigInt(autoSumKrw) > 0n ? autoSumKrw : null,
            claim_state: "submitted",
            submitted_on: submittedOn,
          },
        }),
      ),
    onSuccess: () => {
      setSelectedIds([]);
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const toggleExpense = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="보험 청구 등록">
      {policies.length === 0 ? (
        <p className="py-4 text-sm text-[var(--text-muted)]">
          먼저 &ldquo;내 보험 계약&rdquo; 탭에서 보험 계약을 1건 이상 등록해 주세요.
        </p>
      ) : (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            mutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="space-y-1">
            <label htmlFor="cl-pol" className="text-xs font-semibold text-[var(--text-secondary)]">
              청구할 보험 계약 *
            </label>
            <select
              id="cl-pol"
              value={resolvedPolicyId}
              onChange={(e) => setPolicyId(e.target.value)}
              className="sb-input"
            >
              {policies.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.insurer} · {p.product_name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-[var(--text-secondary)]">
              포함할 영수증 선택 (청구액 자동 합산)
            </p>
            <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--border)] p-2">
              {expenses.length === 0 ? (
                <p className="py-2 text-center text-xs text-[var(--text-muted)]">
                  선택할 진료·약국 비용이 없어요.
                </p>
              ) : (
                expenses.map((ex) => (
                  <label
                    key={ex.id}
                    className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs hover:bg-[var(--surface-subtle)]"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(ex.id)}
                        onChange={() => toggleExpense(ex.id)}
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                      <span className="truncate font-medium text-[var(--text)]">
                        {formatDateKo(ex.cash.occurred_on)} · {ex.provider_name || "의료비"}
                      </span>
                    </span>
                    <span className="shrink-0 font-bold tabular-nums">
                      {formatKrw(ex.cash.amount_krw)}
                    </span>
                  </label>
                ))
              )}
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl bg-[var(--accent-soft)] px-3.5 py-2.5 text-sm">
            <span className="font-semibold text-[var(--accent-text)]">자동 합산 청구액</span>
            <strong className="font-extrabold text-[var(--accent-text)] tabular-nums">
              {formatKrw(autoSumKrw)}
            </strong>
          </div>

          <div className="space-y-1">
            <label htmlFor="cl-date" className="text-xs font-semibold text-[var(--text-secondary)]">
              청구일
            </label>
            <input
              id="cl-date"
              type="date"
              value={submittedOn}
              onChange={(e) => setSubmittedOn(e.target.value)}
              className="sb-input"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
              {mutation.isPending ? "등록 중..." : "청구 등록"}
            </button>
          </div>
        </form>
      )}
    </BottomSheet>
  );
}

function RecordPayoutSheet({
  claim,
  onClose,
  onSaved,
}: {
  claim: components["schemas"]["ClaimListItem"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [amount, setAmount] = useState("");
  const [occurredOn, setOccurredOn] = useState(todaySeoul());
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!claim) return;
    setAmount(sanitizeKrwInput(claim.decided_krw || claim.requested_krw || ""));
    setOccurredOn(todaySeoul());
    setNote("");
  }, [claim]);

  const mutation = useMutation({
    mutationFn: () => {
      if (!claim) throw new Error("no claim");
      const cleanAmt = sanitizeKrwInput(amount);
      if (!cleanAmt || parseKrwBigInt(cleanAmt) <= 0n) {
        throw new Error("수령 금액을 1원 이상 입력해 주세요.");
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/insurance/payouts", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            amount_krw: cleanAmt,
            occurred_on: occurredOn,
            insurer_note: note.trim() || "보험금 입금",
            allocations: [
              {
                case_id: claim.case_id,
                claim_id: claim.id,
                policy_id: claim.policy_id,
                benefit_type: "reimbursement",
                amount_krw: cleanAmt,
              },
            ],
          },
        }),
      );
    },
    onSuccess: () => {
      setAmount("");
      setNote("");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={Boolean(claim)}
      onClose={onClose}
      title="보험금 수령 기록"
      subtitle="실제로 입금된 보험금을 기록하면 사건 정산에 즉시 반영돼요."
    >
      {claim && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="space-y-1">
            <label htmlFor="po-amt" className="text-xs font-semibold text-[var(--text-secondary)]">
              수령 금액 (원) *
            </label>
            <input
              id="po-amt"
              required
              inputMode="numeric"
              value={formatKrwInputDisplay(amount)}
              onChange={(e) => setAmount(sanitizeKrwInput(e.target.value))}
              placeholder="실제 입금 금액 입력"
              className="sb-input text-right font-bold tabular-nums"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="po-date" className="text-xs font-semibold text-[var(--text-secondary)]">
              입금일 *
            </label>
            <input
              id="po-date"
              type="date"
              required
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
              className="sb-input"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="po-note" className="text-xs font-semibold text-[var(--text-secondary)]">
              메모 (선택)
            </label>
            <input
              id="po-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="예: 실손 통원비 지급"
              className="sb-input"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
              {mutation.isPending ? "저장 중..." : "수령 완료 저장"}
            </button>
          </div>
        </form>
      )}
    </BottomSheet>
  );
}

function EditNodeSheet({
  caseId,
  node,
  onClose,
  onSaved,
}: {
  caseId: string;
  node: components["schemas"]["MedicalNodeResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [providerName, setProviderName] = useState("");
  const [label, setLabel] = useState("");
  const [startOn, setStartOn] = useState("");
  const [note, setNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!node) return;
    setProviderName(node.provider_name ?? "");
    setLabel(node.label);
    setStartOn(node.start_on ?? todaySeoul());
    setNote(node.note ?? "");
    setConfirmDelete(false);
  }, [node]);

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!node) throw new Error("missing node");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/cases/{case_id}/nodes/{node_id}", {
          params: {
            path: { case_id: caseId, node_id: node.id },
            header: { "If-Match": `"${node.version}"` },
          },
          body: {
            label: label.trim() || providerName.trim() || node.label,
            provider_name: providerName.trim() || null,
            start_on: startOn || node.start_on,
            note: note.trim() || null,
          },
        }),
      );
    },
    onSuccess: () => {
      toast("진료·약국 내역을 수정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useMutation({
    mutationFn: () => {
      if (!node) throw new Error("missing node");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/insurance/cases/{case_id}/nodes/{node_id}", {
          params: {
            path: { case_id: caseId, node_id: node.id },
            header: { "If-Match": `"${node.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("진료·약국 항목을 삭제했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!node) return null;

  return (
    <BottomSheet open={Boolean(node)} onClose={onClose} title="진료·약국 항목 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="en-prov" className="text-xs font-semibold text-[var(--text-secondary)]">
            병원/약국 이름
          </label>
          <input
            id="en-prov"
            value={providerName}
            onChange={(e) => setProviderName(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="en-lbl" className="text-xs font-semibold text-[var(--text-secondary)]">
              항목 제목 *
            </label>
            <input
              id="en-lbl"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="en-dt" className="text-xs font-semibold text-[var(--text-secondary)]">
              방문일 *
            </label>
            <input
              id="en-dt"
              type="date"
              required
              value={startOn}
              onChange={(e) => setStartOn(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="en-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="en-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmDelete ? (
            <button
              type="button"
              disabled={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate()}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              정말 삭제
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
            >
              <Trash2 className="h-3.5 w-3.5" /> 삭제
            </button>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={saveMutation.isPending} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditExpenseSheet({
  expense,
  onClose,
  onSaved,
}: {
  expense: components["schemas"]["ExpenseListItem"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [amount, setAmount] = useState("");
  const [occurredOn, setOccurredOn] = useState("");
  const [providerName, setProviderName] = useState("");
  const [note, setNote] = useState("");
  const [confirmVoid, setConfirmVoid] = useState(false);

  useEffect(() => {
    if (!expense) return;
    setAmount(sanitizeKrwInput(expense.cash.amount_krw));
    setOccurredOn(expense.cash.occurred_on ?? todaySeoul());
    setProviderName(expense.provider_name ?? "");
    setNote(expense.cash.note ?? "");
    setConfirmVoid(false);
  }, [expense]);

  const correctMutation = useMutation({
    mutationFn: () => {
      if (!expense) throw new Error("missing expense");
      const cleanAmt = sanitizeKrwInput(amount);
      if (!cleanAmt || parseKrwBigInt(cleanAmt) <= 0n) {
        throw new Error("금액을 1원 이상 입력해 주세요.");
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/insurance/medical-expenses/{resource_id}/correct", {
          params: {
            path: { resource_id: expense.id },
            header: {
              "If-Match": `"${expense.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            case_id: expense.case_id,
            node_id: expense.node_id,
            amount_krw: cleanAmt,
            occurred_on: occurredOn || expense.cash.occurred_on || todaySeoul(),
            provider_name: providerName.trim() || null,
            note: note.trim() || null,
            reason: "의료비 정정",
          },
        }),
      );
    },
    onSuccess: () => {
      toast("의료비 기록을 정정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const voidMutation = useMutation({
    mutationFn: () => {
      if (!expense) throw new Error("missing expense");
      return apiCall(() =>
        apiClient.POST("/api/v1/insurance/medical-expenses/{resource_id}/void", {
          params: {
            path: { resource_id: expense.id },
            header: {
              "If-Match": `"${expense.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: { reason: "의료비 기록 취소" },
        }),
      );
    },
    onSuccess: () => {
      toast("의료비 기록을 취소했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!expense) return null;

  return (
    <BottomSheet open={Boolean(expense)} onClose={onClose} title="의료비 정정·취소">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          correctMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="ex-amt" className="text-xs font-semibold text-[var(--text-secondary)]">
              금액 (원) *
            </label>
            <input
              id="ex-amt"
              required
              inputMode="numeric"
              value={formatKrwInputDisplay(amount)}
              onChange={(e) => setAmount(sanitizeKrwInput(e.target.value))}
              className="sb-input text-right font-bold tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="ex-dt" className="text-xs font-semibold text-[var(--text-secondary)]">
              결제일 *
            </label>
            <input
              id="ex-dt"
              type="date"
              required
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="ex-prov" className="text-xs font-semibold text-[var(--text-secondary)]">
            병원/약국
          </label>
          <input
            id="ex-prov"
            value={providerName}
            onChange={(e) => setProviderName(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="ex-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모
          </label>
          <input
            id="ex-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmVoid ? (
            <button
              type="button"
              disabled={voidMutation.isPending}
              onClick={() => voidMutation.mutate()}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              기록 취소 확인
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmVoid(true)}
              className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
            >
              <Trash2 className="h-3.5 w-3.5" /> 기록 취소
            </button>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              닫기
            </button>
            <button type="submit" disabled={correctMutation.isPending} className="sb-btn-primary">
              {correctMutation.isPending ? "정정 중..." : "정정 저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditClaimSheet({
  claim,
  onClose,
  onSaved,
}: {
  claim: components["schemas"]["ClaimListItem"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [claimState, setClaimState] = useState<ClaimStateValue>("submitted");
  const [submittedOn, setSubmittedOn] = useState("");
  const [requestedKrw, setRequestedKrw] = useState("");
  const [decidedKrw, setDecidedKrw] = useState("");
  const [claimRef, setClaimRef] = useState("");
  const [decisionNote, setDecisionNote] = useState("");

  useEffect(() => {
    if (!claim) return;
    setClaimState(claim.claim_state);
    setSubmittedOn(claim.submitted_on ?? "");
    setRequestedKrw(sanitizeKrwInput(claim.requested_krw ?? ""));
    setDecidedKrw(sanitizeKrwInput(claim.decided_krw ?? ""));
    setClaimRef(claim.claim_reference ?? "");
    setDecisionNote(claim.decision_note ?? "");
  }, [claim]);

  const mutation = useMutation({
    mutationFn: () => {
      if (!claim) throw new Error("missing claim");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/claims/{claim_id}", {
          params: {
            path: { claim_id: claim.id },
            header: { "If-Match": `"${claim.version}"` },
          },
          body: {
            claim_state: claimState,
            submitted_on: submittedOn || null,
            requested_krw: sanitizeKrwInput(requestedKrw) || null,
            decided_krw: sanitizeKrwInput(decidedKrw) || null,
            claim_reference: claimRef.trim() || null,
            decision_note: decisionNote.trim() || null,
            reason: "청구 상태·정보 수정",
          },
        }),
      );
    },
    onSuccess: () => {
      toast("보험 청구 정보를 수정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!claim) return null;

  return (
    <BottomSheet open={Boolean(claim)} onClose={onClose} title="보험 청구 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="ec-st" className="text-xs font-semibold text-[var(--text-secondary)]">
              청구 상태
            </label>
            <select
              id="ec-st"
              value={claimState}
              onChange={(e) => setClaimState(e.target.value as ClaimStateValue)}
              className="sb-input"
            >
              <option value="draft">작성 중</option>
              <option value="submitted">접수됨</option>
              <option value="documents_required">서류 보완 필요</option>
              <option value="reviewing">심사 중</option>
              <option value="decided">지급 결정</option>
              <option value="closed">종결</option>
              <option value="withdrawn">취하</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="ec-dt" className="text-xs font-semibold text-[var(--text-secondary)]">
              청구일
            </label>
            <input
              id="ec-dt"
              type="date"
              value={submittedOn}
              onChange={(e) => setSubmittedOn(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="ec-req" className="text-xs font-semibold text-[var(--text-secondary)]">
              청구 금액 (원)
            </label>
            <input
              id="ec-req"
              inputMode="numeric"
              value={formatKrwInputDisplay(requestedKrw)}
              onChange={(e) => setRequestedKrw(sanitizeKrwInput(e.target.value))}
              className="sb-input text-right tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="ec-dec" className="text-xs font-semibold text-[var(--text-secondary)]">
              결정 금액 (원)
            </label>
            <input
              id="ec-dec"
              inputMode="numeric"
              value={formatKrwInputDisplay(decidedKrw)}
              onChange={(e) => setDecidedKrw(sanitizeKrwInput(e.target.value))}
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="ec-ref" className="text-xs font-semibold text-[var(--text-secondary)]">
            접수 번호 (선택)
          </label>
          <input
            id="ec-ref"
            value={claimRef}
            onChange={(e) => setClaimRef(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="ec-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            심사·결정 메모 (선택)
          </label>
          <input
            id="ec-note"
            value={decisionNote}
            onChange={(e) => setDecisionNote(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditPayoutSheet({
  payout,
  onClose,
  onSaved,
}: {
  payout: components["schemas"]["PayoutListItem"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [amount, setAmount] = useState("");
  const [allocAmounts, setAllocAmounts] = useState<string[]>([]);
  const [occurredOn, setOccurredOn] = useState("");
  const [note, setNote] = useState("");
  const [confirmVoid, setConfirmVoid] = useState(false);

  const detailQuery = useQuery({
    queryKey: ["insurance", "payout-detail", payout?.id ?? ""],
    enabled: Boolean(payout?.id),
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/payouts/{resource_id}", {
          params: { path: { resource_id: payout!.id } },
        }),
      ),
  });

  useEffect(() => {
    if (!payout) return;
    setAmount(sanitizeKrwInput(payout.cash.amount_krw));
    setOccurredOn(payout.cash.occurred_on ?? todaySeoul());
    setNote(payout.insurer_note ?? "");
    setConfirmVoid(false);
  }, [payout]);

  useEffect(() => {
    const detail = detailQuery.data;
    if (!detail) return;
    setAllocAmounts(detail.allocations.map((a) => sanitizeKrwInput(a.amount_krw)));
  }, [detailQuery.data]);

  const isMultiAllocation = (detailQuery.data?.allocations.length ?? 0) > 1;

  const correctMutation = useMutation({
    mutationFn: () => {
      const detail = detailQuery.data;
      if (!payout || !detail) throw new Error("수령 정보를 불러오는 중이에요.");
      if (detail.allocations.length === 0) throw new Error("배분 정보가 없어 정정할 수 없어요.");
      let totalAmt: string;
      let allocationsPayload: Array<{
        case_id: string;
        policy_id: string | null;
        claim_id: string | null;
        benefit_type: components["schemas"]["BenefitType"];
        amount_krw: string;
      }>;
      if (detail.allocations.length > 1) {
        let sum = 0n;
        allocationsPayload = detail.allocations.map((alloc, idx) => {
          const clean = sanitizeKrwInput(allocAmounts[idx] ?? "");
          const val = parseKrwBigInt(clean);
          if (!clean || val <= 0n) {
            throw new Error(`배분 #${idx + 1} 금액을 1원 이상 입력해 주세요.`);
          }
          sum += val;
          return {
            case_id: alloc.case_id,
            policy_id: alloc.policy_id ?? null,
            claim_id: alloc.claim_id ?? null,
            benefit_type: alloc.benefit_type,
            amount_krw: clean,
          };
        });
        totalAmt = sum.toString();
      } else {
        const cleanAmt = sanitizeKrwInput(amount);
        if (!cleanAmt || parseKrwBigInt(cleanAmt) <= 0n) {
          throw new Error("금액을 1원 이상 입력해 주세요.");
        }
        const firstAlloc = detail.allocations[0]!;
        totalAmt = cleanAmt;
        allocationsPayload = [
          {
            case_id: firstAlloc.case_id,
            policy_id: firstAlloc.policy_id ?? null,
            claim_id: firstAlloc.claim_id ?? null,
            benefit_type: firstAlloc.benefit_type,
            amount_krw: cleanAmt,
          },
        ];
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/insurance/payouts/{resource_id}/correct", {
          params: {
            path: { resource_id: payout.id },
            header: {
              "If-Match": `"${detail.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            amount_krw: totalAmt,
            occurred_on: occurredOn || payout.cash.occurred_on || todaySeoul(),
            insurer_note: note.trim() || "보험금 입금",
            reason: "보험금 수령 정정",
            allocations: allocationsPayload,
          },
        }),
      );
    },
    onSuccess: () => {
      toast("보험금 수령 기록을 정정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const voidMutation = useMutation({
    mutationFn: () => {
      if (!payout) throw new Error("missing payout");
      const version = detailQuery.data?.version ?? payout.version;
      return apiCall(() =>
        apiClient.POST("/api/v1/insurance/payouts/{resource_id}/void", {
          params: {
            path: { resource_id: payout.id },
            header: {
              "If-Match": `"${version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: { reason: "보험금 수령 취소" },
        }),
      );
    },
    onSuccess: () => {
      toast("보험금 수령 기록을 취소했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!payout) return null;

  return (
    <BottomSheet open={Boolean(payout)} onClose={onClose} title="수령 보험금 정정·취소">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          correctMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-3">
          {!isMultiAllocation && (
            <div className="space-y-1">
              <label
                htmlFor="epo-amt"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                수령 금액 (원) *
              </label>
              <input
                id="epo-amt"
                required
                inputMode="numeric"
                value={formatKrwInputDisplay(amount)}
                onChange={(e) => setAmount(sanitizeKrwInput(e.target.value))}
                className="sb-input text-right font-bold tabular-nums"
              />
            </div>
          )}
          <div className={`space-y-1 ${isMultiAllocation ? "col-span-2" : ""}`}>
            <label htmlFor="epo-dt" className="text-xs font-semibold text-[var(--text-secondary)]">
              입금일 *
            </label>
            <input
              id="epo-dt"
              type="date"
              required
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>
        {isMultiAllocation && detailQuery.data && (
          <div className="space-y-2 rounded-2xl bg-[var(--surface-subtle)] p-3">
            <p className="text-xs font-semibold text-[var(--text-secondary)]">
              배분별 금액 ({detailQuery.data.allocations.length}건 · 합계 자동 계산)
            </p>
            {detailQuery.data.allocations.map((alloc, idx) => (
              <div key={alloc.id} className="flex items-center gap-2">
                <label
                  htmlFor={`epo-alloc-${idx}`}
                  className="w-24 shrink-0 text-xs text-[var(--text-muted)]"
                >
                  배분 #{idx + 1} ({alloc.benefit_type === "reimbursement" ? "실손" : "정액"})
                </label>
                <input
                  id={`epo-alloc-${idx}`}
                  required
                  inputMode="numeric"
                  value={formatKrwInputDisplay(allocAmounts[idx] ?? "")}
                  onChange={(e) => {
                    const next = [...allocAmounts];
                    next[idx] = sanitizeKrwInput(e.target.value);
                    setAllocAmounts(next);
                  }}
                  className="sb-input text-right font-bold tabular-nums"
                />
              </div>
            ))}
          </div>
        )}
        <div className="space-y-1">
          <label htmlFor="epo-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모
          </label>
          <input
            id="epo-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmVoid ? (
            <button
              type="button"
              disabled={voidMutation.isPending}
              onClick={() => voidMutation.mutate()}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              수령 취소 확인
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmVoid(true)}
              className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
            >
              <Trash2 className="h-3.5 w-3.5" /> 수령 취소
            </button>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              닫기
            </button>
            <button
              type="submit"
              disabled={correctMutation.isPending || detailQuery.isLoading}
              className="sb-btn-primary"
            >
              {correctMutation.isPending ? "정정 중..." : "정정 저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}
