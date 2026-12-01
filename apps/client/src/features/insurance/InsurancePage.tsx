import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  ArrowRight,
  Copy,
  Eye,
  EyeOff,
  FileText,
  Plus,
  ShieldCheck,
  Stethoscope,
} from "lucide-react";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { nativeAuth } from "../../platform/nativeAuth";
import { useAuth } from "../auth/AuthProvider";
import { formatDateKo, formatKrw, todaySeoul } from "../../shared/format";
import {
  OwnerFilterBar,
  OwnerSelect,
  ownerMatches,
  personLabel,
  useHouseholdPeople,
} from "../../shared/OwnerFilterBar";
import type { OwnerFilterValue } from "../../shared/OwnerFilterBar";
import { BottomSheet } from "../../shared/BottomSheet";
import { DocumentSection } from "../../shared/DocumentSection";
import { Badge, EmptyState, ErrorBanner, PageSkeleton, SegmentedTabs } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";

type InsTab = "cases" | "policies" | "payouts";

const TREATMENT_KO: Record<string, string> = {
  in_progress: "치료 중",
  completed: "치료 완료",
  monitoring: "경과 관찰",
};

const FINANCIAL_KO: Record<string, string> = {
  open: "정산 진행 중",
  settled: "정산 완료",
};

export function InsurancePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (searchParams.get("tab") as InsTab) || "cases";
  const [tab, setTab] = useState<InsTab>(
    ["cases", "policies", "payouts"].includes(initialTab) ? initialTab : "cases",
  );
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();

  const handleTab = (next: InsTab) => {
    setTab(next);
    setSearchParams(next === "cases" ? {} : { tab: next }, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">보험·의료비</h1>
        <p className="text-xs text-[var(--text-muted)]">
          사건 안에서 진료·약국·영수증·청구·보험금 수령까지 한 번에 정리해요.
        </p>
      </div>

      <SegmentedTabs
        value={tab}
        onChange={handleTab}
        items={[
          { id: "cases", label: "사건·청구" },
          { id: "policies", label: "내 보험 계약" },
          { id: "payouts", label: "수령 내역" },
        ]}
      />

      <OwnerFilterBar
        people={people}
        value={ownerFilter}
        onChange={setOwnerFilter}
        currentMemberId={member?.member_id}
        includeJoint={false}
      />

      {tab === "cases" && <CasesTab ownerFilter={ownerFilter} />}
      {tab === "policies" && <PoliciesTab ownerFilter={ownerFilter} />}
      {tab === "payouts" && <PayoutsTab />}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 1. Insurance Cases Tab                                                     */
/* -------------------------------------------------------------------------- */

function CasesTab({ ownerFilter }: { ownerFilter: OwnerFilterValue }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [createOpen, setCreateOpen] = useState(false);

  const [title, setTitle] = useState("");
  const [patientId, setPatientId] = useState(member?.member_id ?? "");
  const [startOn, setStartOn] = useState(todaySeoul());
  const [diagnosis, setDiagnosis] = useState("");

  const casesQuery = useQuery({
    queryKey: ["insurance", "cases"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/cases", {
          params: { query: { limit: 100 } },
        }),
      ),
  });

  const resolvedPatient = patientId || people?.find((p) => p.active)?.id || member?.member_id || "";

  const createMutation = useMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/cases", {
          body: {
            title: title.trim(),
            patient_member_id: resolvedPatient,
            start_on: startOn,
            treatment_state: "ongoing",
            financial_state: "open",
            diagnosis_note: diagnosis.trim() || null,
          },
        }),
      ),
    onSuccess: () => {
      setTitle("");
      setDiagnosis("");
      setCreateOpen(false);
      toast("보험 사건을 등록했어요.");
      void qc.invalidateQueries({ queryKey: ["insurance"] });
      void qc.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (casesQuery.isLoading) return <PageSkeleton />;
  if (casesQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(casesQuery.error)}
        onRetry={() => void casesQuery.refetch()}
      />
    );
  }

  const cases = (casesQuery.data?.items ?? []).filter((c) =>
    ownerMatches(ownerFilter, c.patient_member_id, "individual"),
  );

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="sb-btn-primary !min-h-10 text-xs"
        >
          <Plus className="h-4 w-4" />새 사건 등록
        </button>
      </div>

      {cases.length === 0 ? (
        <EmptyState
          icon={<Stethoscope className="h-6 w-6" />}
          title="등록된 보험 사건이 없어요"
          description="병원 진료나 상해·질병 건을 사건으로 만들어 두면 진료·약국 영수증부터 청구·수령까지 한눈에 정산돼요."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {cases.map((c) => (
            <Link
              key={c.id}
              to={`/insurance/cases/${c.id}`}
              className="sb-card p-4 flex flex-col justify-between gap-3 transition-all hover:border-[var(--accent)]/60"
            >
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone="accent">
                    {personLabel(people, c.patient_member_id, "individual")}
                  </Badge>
                  <Badge tone={c.financial_state === "settled" ? "positive" : "warning"}>
                    {FINANCIAL_KO[c.financial_state] ?? c.financial_state}
                  </Badge>
                  <Badge tone="neutral">
                    {TREATMENT_KO[c.treatment_state] ?? c.treatment_state}
                  </Badge>
                </div>
                <h3 className="mt-2 text-base font-bold text-[var(--text)]">{c.title}</h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  시작일 {formatDateKo(c.start_on)}
                  {c.end_on ? ` ~ ${formatDateKo(c.end_on)}` : ""}
                </p>
              </div>
              <div className="flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs">
                <span className="text-[var(--text-muted)]">
                  최종 본인부담{" "}
                  <strong className="font-bold text-[var(--text)] tabular-nums">
                    {formatKrw(c.net_burden_krw)}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--accent-text)]">
                  열기 <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}

      <BottomSheet open={createOpen} onClose={() => setCreateOpen(false)} title="새 보험 사건 등록">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="space-y-1">
            <label
              htmlFor="ic-title"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              사건 이름 *
            </label>
            <input
              id="ic-title"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="예: 발목 염좌 통원, 아이 중이염 진료"
              className="sb-input"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="ic-who"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                진료 대상자
              </label>
              <OwnerSelect
                id="ic-who"
                people={people}
                value={resolvedPatient}
                onChange={setPatientId}
                allowJoint={false}
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="ic-date"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                시작일 *
              </label>
              <input
                id="ic-date"
                type="date"
                required
                value={startOn}
                onChange={(e) => setStartOn(e.target.value)}
                className="sb-input"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="ic-note" className="text-xs font-semibold text-[var(--text-secondary)]">
              진단·메모 (선택)
            </label>
            <input
              id="ic-note"
              value={diagnosis}
              onChange={(e) => setDiagnosis(e.target.value)}
              placeholder="예: 정형외과 물리치료 3회"
              className="sb-input"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={createMutation.isPending} className="sb-btn-primary">
              {createMutation.isPending ? "등록 중..." : "사건 만들기"}
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Insurance Policies Tab (Direct Reveal + 50MB PDF Policy Booklets)       */
/* -------------------------------------------------------------------------- */

function PoliciesTab({ ownerFilter }: { ownerFilter: OwnerFilterValue }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [createOpen, setCreateOpen] = useState(false);
  const [docPolicy, setDocPolicy] = useState<components["schemas"]["PolicyResponse"] | null>(null);
  const [revealedNumbers, setRevealedNumbers] = useState<Record<string, string>>({});

  const [insurer, setInsurer] = useState("");
  const [productName, setProductName] = useState("");
  const [insuredId, setInsuredId] = useState(member?.member_id ?? "");
  const [policyNumber, setPolicyNumber] = useState("");
  const [coverageStart, setCoverageStart] = useState(todaySeoul());

  const policiesQuery = useQuery({
    queryKey: ["insurance", "policies"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/policies", {
          params: { query: { limit: 100 } },
        }),
      ),
  });

  const revealPolicy = async (policyId: string) => {
    if (revealedNumbers[policyId]) {
      setRevealedNumbers((prev) => {
        const next = { ...prev };
        delete next[policyId];
        return next;
      });
      return;
    }
    try {
      const res = await apiCall(() =>
        apiClient.POST("/api/v1/insurance/policies/{policy_id}/reveal", {
          params: { path: { policy_id: policyId } },
        }),
      );
      setRevealedNumbers((prev) => ({ ...prev, [policyId]: res.policy_number }));
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  const copyPolicyNumber = async (policyId: string, label: string) => {
    try {
      let num = revealedNumbers[policyId];
      if (!num) {
        const res = await apiCall(() =>
          apiClient.POST("/api/v1/insurance/policies/{policy_id}/reveal", {
            params: { path: { policy_id: policyId } },
          }),
        );
        num = res.policy_number;
      }
      const ok = await nativeAuth.copySensitiveText(num, `${label} 증권번호`);
      toast(ok ? "증권번호를 복사했어요." : "복사하지 못했어요.");
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  const createMutation = useMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/policies", {
          body: {
            insurer: insurer.trim(),
            product_name: productName.trim(),
            coverage_start: coverageStart,
            insured_member_id: insuredId || null,
            policyholder_member_id: insuredId || null,
            policy_number: policyNumber.trim() || null,
            status: "active",
          },
        }),
      ),
    onSuccess: () => {
      setInsurer("");
      setProductName("");
      setPolicyNumber("");
      setCreateOpen(false);
      toast("보험 계약을 등록했어요.");
      void qc.invalidateQueries({ queryKey: ["insurance", "policies"] });
      void qc.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (policiesQuery.isLoading) return <PageSkeleton />;
  if (policiesQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(policiesQuery.error)}
        onRetry={() => void policiesQuery.refetch()}
      />
    );
  }

  const policies = (policiesQuery.data?.items ?? []).filter(
    (p) =>
      ownerFilter === "all" ||
      ownerMatches(ownerFilter, p.insured_member_id, "individual") ||
      ownerMatches(ownerFilter, p.policyholder_member_id, "individual"),
  );

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="sb-btn-primary !min-h-10 text-xs"
        >
          <Plus className="h-4 w-4" />
          보험 계약 추가
        </button>
      </div>

      {policies.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck className="h-6 w-6" />}
          title="등록된 보험 계약이 없어요"
          description="실손, 종합, 어린이, 운전자 보험을 등록하고 PDF 약관(최대 50MB)을 함께 보관해 보세요."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {policies.map((p) => {
            const revealed = revealedNumbers[p.id];
            return (
              <article key={p.id} className="sb-card p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="accent">{p.insurer}</Badge>
                      {p.insured_member_id && (
                        <Badge tone="neutral">
                          피보험자 {personLabel(people, p.insured_member_id, "individual")}
                        </Badge>
                      )}
                    </div>
                    <h3 className="mt-1.5 truncate text-base font-bold text-[var(--text)]">
                      {p.product_name}
                    </h3>
                    <p className="text-xs text-[var(--text-muted)]">
                      보장 {formatDateKo(p.coverage_start)}
                      {p.coverage_end ? ` ~ ${formatDateKo(p.coverage_end)}` : " ~"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDocPolicy(p)}
                    className="sb-btn-secondary !min-h-8 !px-2.5 text-xs shrink-0"
                  >
                    <FileText className="h-3.5 w-3.5" /> 약관
                  </button>
                </div>

                {p.has_number && (
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--surface-subtle)] px-3 py-2">
                    <span className="truncate font-mono text-xs font-semibold text-[var(--text)] tabular-nums">
                      {revealed ?? p.masked_number ?? "증권번호 저장됨"}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void revealPolicy(p.id)}
                        aria-label={revealed ? "증권번호 숨기기" : "증권번호 보기"}
                        className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface)]"
                      >
                        {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => void copyPolicyNumber(p.id, p.product_name)}
                        aria-label="증권번호 복사"
                        className="rounded-lg p-1.5 text-[var(--accent-text)] hover:bg-[var(--surface)]"
                      >
                        <Copy className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Policy Booklet Attachment Sheet */}
      <BottomSheet
        open={Boolean(docPolicy)}
        onClose={() => setDocPolicy(null)}
        title={docPolicy ? `${docPolicy.product_name} 약관·증권` : "보험 서류"}
        subtitle="최대 50MB PDF 약관이나 증권 사진을 첨부해 둘 수 있어요."
      >
        {docPolicy && (
          <DocumentSection
            targetKind="policy"
            targetId={docPolicy.id}
            title="보험 약관·첨부 파일"
            compact
          />
        )}
      </BottomSheet>

      {/* Create Policy Sheet */}
      <BottomSheet open={createOpen} onClose={() => setCreateOpen(false)} title="새 보험 계약 추가">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="ip-co" className="text-xs font-semibold text-[var(--text-secondary)]">
                보험사 *
              </label>
              <input
                id="ip-co"
                required
                value={insurer}
                onChange={(e) => setInsurer(e.target.value)}
                placeholder="예: 삼성화재, 현대해상"
                className="sb-input"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="ip-start"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                보장 시작일 *
              </label>
              <input
                id="ip-start"
                type="date"
                required
                value={coverageStart}
                onChange={(e) => setCoverageStart(e.target.value)}
                className="sb-input"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="ip-name" className="text-xs font-semibold text-[var(--text-secondary)]">
              상품명 *
            </label>
            <input
              id="ip-name"
              required
              value={productName}
              onChange={(e) => setProductName(e.target.value)}
              placeholder="예: 4세대 실손의료보험"
              className="sb-input"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="ip-who" className="text-xs font-semibold text-[var(--text-secondary)]">
              피보험자 (가족 구성원)
            </label>
            <OwnerSelect
              id="ip-who"
              people={people}
              value={insuredId}
              onChange={setInsuredId}
              allowJoint={false}
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="ip-num" className="text-xs font-semibold text-[var(--text-secondary)]">
              증권번호 (선택 · 서버 암호화 저장)
            </label>
            <input
              id="ip-num"
              value={policyNumber}
              onChange={(e) => setPolicyNumber(e.target.value)}
              placeholder="예: 1234-5678-9012"
              className="sb-input"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={createMutation.isPending} className="sb-btn-primary">
              {createMutation.isPending ? "저장 중..." : "계약 저장"}
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Insurance Payouts Tab                                                   */
/* -------------------------------------------------------------------------- */

function PayoutsTab() {
  const query = useQuery({
    queryKey: ["insurance", "payouts"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/payouts", {
          params: { query: { limit: 100 } },
        }),
      ),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  }

  const items = query.data?.items ?? [];

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<ShieldCheck className="h-6 w-6" />}
        title="아직 수령한 보험금 기록이 없어요"
        description="보험 사건 상세에서 청구별로 보험금 수령을 바로 기록할 수 있어요."
      />
    );
  }

  return (
    <div className="sb-card divide-y divide-[var(--border)]/70">
      {items.map((p) => (
        <div key={p.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-[var(--text)]">
              {p.insurer_note || "보험금 수령"}
            </p>
            <p className="text-xs text-[var(--text-muted)]">
              {formatDateKo(p.cash.occurred_on)}
              {p.cash.note ? ` · ${p.cash.note}` : ""}
            </p>
          </div>
          <span className="shrink-0 text-sm font-extrabold text-[var(--positive)] tabular-nums">
            +{formatKrw(p.cash.amount_krw)}
          </span>
        </div>
      ))}
    </div>
  );
}
