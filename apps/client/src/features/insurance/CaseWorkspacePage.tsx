import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Link, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  FileCheck2,
  Pill,
  Plus,
  Receipt,
  Sparkles,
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
import { Badge, ErrorBanner, PageSkeleton } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";

const CLAIM_STATE_KO: Record<
  string,
  { label: string; tone: "neutral" | "accent" | "positive" | "warning" | "danger" }
> = {
  draft: { label: "작성 중", tone: "neutral" },
  submitted: { label: "접수됨", tone: "accent" },
  documents_required: { label: "서류 보완 필요", tone: "danger" },
  under_review: { label: "심사 중", tone: "warning" },
  approved: { label: "지급 결정", tone: "positive" },
  paid: { label: "지급 완료", tone: "positive" },
  denied: { label: "부지급", tone: "danger" },
  withdrawn: { label: "취하", tone: "neutral" },
};

export function CaseWorkspacePage() {
  const { id: caseId = "" } = useParams();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();

  const [quickVisitOpen, setQuickVisitOpen] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);
  const [payoutClaim, setPayoutClaim] = useState<components["schemas"]["ClaimListItem"] | null>(
    null,
  );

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

  const invalidateCase = () => {
    void qc.invalidateQueries({ queryKey: ["insurance"] });
    void qc.invalidateQueries({ queryKey: ["overview"] });
  };

  if (caseQuery.isLoading || summaryQuery.isLoading) return <PageSkeleton />;
  if (caseQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(caseQuery.error)}
        onRetry={() => void caseQuery.refetch()}
      />
    );
  }

  const icase = caseQuery.data;
  const summary = summaryQuery.data;
  if (!icase || !summary) return null;

  const nodes = nodesQuery.data?.items ?? [];
  const expenses = (expensesQuery.data?.items ?? []).filter((e) => e.cash.state === "active");
  const claims = claimsQuery.data?.items ?? [];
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
              const nodeExpenses = expenses.filter((e) => e.node_id === node.id);
              const isPharmacy = node.kind === "prescription" || node.kind === "pharmacy";
              return (
                <div
                  key={node.id}
                  className={`rounded-2xl border border-[var(--border)] p-3.5 ${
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
                          {isPharmacy ? "약국" : "병원 진료"} · {formatDateKo(node.start_on)}
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 text-sm font-extrabold text-[var(--text)] tabular-nums">
                      {formatKrw(addKrw(nodeExpenses.map((e) => e.cash.amount_krw)))}
                    </span>
                  </div>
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

                    <button
                      type="button"
                      onClick={() => setPayoutClaim(claim)}
                      className="sb-btn-primary !min-h-9 !px-3 text-xs"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      보험금 수령 기록
                    </button>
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
      </section>

      {/* Case Attachments (50MB PDF / Images, NO card-photo checkbox) */}
      <DocumentSection targetKind="case" targetId={caseId} title="진단서·영수증 첨부 서류" />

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

      {/* Direct 1-Step Payout Sheet */}
      <RecordPayoutSheet
        claim={payoutClaim}
        onClose={() => setPayoutClaim(null)}
        onSaved={() => {
          setPayoutClaim(null);
          toast("보험금 수령을 기록했어요.");
          invalidateCase();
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
  const [occurredOn, setOccurredOn] = useState(todaySeoul());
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
            visit_kind: "outpatient",
            hospital_name: hospitalName.trim(),
            hospital_amount_krw: sanitizeKrwInput(hospitalAmount) || null,
            pharmacy_name: pharmacyName.trim() || null,
            pharmacy_amount_krw: sanitizeKrwInput(pharmacyAmount) || null,
            note: note.trim() || null,
          },
        }),
      ),
    onSuccess: () => {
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
  const [submittedOn, setSubmittedOn] = useState(todaySeoul());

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

  const mutation = useMutation({
    mutationFn: () => {
      if (!claim) throw new Error("no claim");
      const cleanAmt = sanitizeKrwInput(amount || claim.requested_krw || "");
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
              value={formatKrwInputDisplay(amount || claim.requested_krw || "")}
              onChange={(e) => setAmount(sanitizeKrwInput(e.target.value))}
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
