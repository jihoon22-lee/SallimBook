import {
  type OwnerFilterValue,
  useHouseholdPeople,
  ownerMatches,
  personLabel,
  OwnerSelect,
} from "../../shared/OwnerFilterBar";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import { useAuth } from "../auth/AuthProvider";
import { useState, useRef, useEffect } from "react";
import { type components } from "@sallimbook/api-client";
import { todaySeoul, formatKrw, formatDateKo } from "../../shared/format";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { nativeAuth } from "../../platform/nativeAuth";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { invalidateInsurance } from "../../shared/invalidations";
import { PageSkeleton, ErrorBanner, EmptyState, Badge } from "../../shared/Skeleton";
import { Plus, ShieldCheck, FileText, Pencil, EyeOff, Eye, Copy } from "lucide-react";
import { PolicyAmounts, PremiumLinks } from "./PremiumLinks";
import { EditPolicySheet } from "./EditPolicySheet";
import { BottomSheet } from "../../shared/BottomSheet";
import { DocumentSection } from "../../shared/DocumentSection";

export function PoliciesTab({
  ownerFilter,
  focusId,
}: {
  ownerFilter: OwnerFilterValue;
  focusId: string | null;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member, appLock } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState<{
    policy: components["schemas"]["PolicyResponse"];
    focusNumber?: boolean;
  } | null>(null);
  const [docPolicy, setDocPolicy] = useState<components["schemas"]["PolicyResponse"] | null>(null);
  const [revealedNumbers, setRevealedNumbers] = useState<Record<string, string>>({});
  const revealTimersRef = useRef<Map<string, number>>(new Map());

  const clearAllRevealed = () => {
    revealTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
    revealTimersRef.current.clear();
    setRevealedNumbers({});
  };

  useEffect(() => {
    if (appLock?.locked) clearAllRevealed();
  }, [appLock?.locked]);

  useEffect(() => {
    const timers = revealTimersRef.current;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") clearAllRevealed();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  const [insurer, setInsurer] = useState("");
  const [productName, setProductName] = useState("");
  const [insuredId, setInsuredId] = useState(member?.member_id ?? "");
  const [policyholderId, setPolicyholderId] = useState(member?.member_id ?? "");
  const [policyNumber, setPolicyNumber] = useState("");
  const [coverageStart, setCoverageStart] = useState(() => todaySeoul());

  useEffect(() => {
    if (!createOpen) setPolicyNumber("");
  }, [createOpen]);

  const policiesQuery = useQuery({
    queryKey: ["insurance", "policies"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/policies", {
            params: { query: { cursor, limit: 100 } },
          }),
        ),
      ),
  });

  const revealPolicy = async (policyId: string) => {
    if (revealedNumbers[policyId]) {
      const existing = revealTimersRef.current.get(policyId);
      if (existing !== undefined) {
        window.clearTimeout(existing);
        revealTimersRef.current.delete(policyId);
      }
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
      const ttlMs = Math.max(5, res.display_for_seconds ?? 30) * 1000;
      const prevTimer = revealTimersRef.current.get(policyId);
      if (prevTimer !== undefined) window.clearTimeout(prevTimer);
      const timerId = window.setTimeout(() => {
        revealTimersRef.current.delete(policyId);
        setRevealedNumbers((prev) => {
          if (!(policyId in prev)) return prev;
          const next = { ...prev };
          delete next[policyId];
          return next;
        });
      }, ttlMs);
      revealTimersRef.current.set(policyId, timerId);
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

  const createMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/policies", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            insurer: insurer.trim(),
            product_name: productName.trim(),
            coverage_start: coverageStart,
            insured_member_id: insuredId || null,
            policyholder_member_id: policyholderId || null,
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
      void invalidateInsurance(qc);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const summary = useQuery({
    queryKey: ["insurance", "summary"],
    queryFn: () => apiCall(() => apiClient.GET("/api/v1/insurance/summary")),
  });
  const byId = new Map(summary.data?.policies?.map((row) => [row.policy_id, row]));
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

      {summary.isError && (
        <ErrorBanner
          message={"계약별 정산을 불러오지 못했어요. " + errorMessageKo(summary.error)}
          onRetry={() => void summary.refetch()}
        />
      )}
      {ownerFilter === "all" && summary.data && (
        <section className="sb-card space-y-2 p-4 text-sm">
          <h2 className="font-semibold">가계 보험 정산 · {summary.data.as_of}</h2>
          <p>
            월 보험료 {formatKrw(summary.data.monthly_premium_krw)} · 추정 포함 누적 납입액{" "}
            {formatKrw(summary.data.paid_total_krw)}
          </p>
          <p>
            순수령액 {formatKrw(summary.data.received_krw)} · 계약 미연결{" "}
            {formatKrw(summary.data.unassigned_received_krw)}
          </p>
          {summary.data.paid_unknown_count > 0 && (
            <p className="text-xs text-[var(--text-muted)]">
              납입액을 확인하지 못한 계약 {summary.data.paid_unknown_count}건은 납입 합계에서
              제외했어요.
            </p>
          )}
        </section>
      )}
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
              <article
                key={p.id}
                className={`sb-card p-4 space-y-3 ${
                  focusId === p.id ? "ring-2 ring-[var(--accent)] border-[var(--accent)]" : ""
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="accent">{p.insurer}</Badge>
                      {p.insured_member_id && (
                        <Badge tone="neutral">
                          피보험자 {personLabel(people, p.insured_member_id, "individual")}
                        </Badge>
                      )}
                      {p.policyholder_member_id &&
                        p.policyholder_member_id !== p.insured_member_id && (
                          <Badge tone="neutral">
                            계약자 {personLabel(people, p.policyholder_member_id, "individual")}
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
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setDocPolicy(p)}
                      className="sb-btn-secondary !min-h-8 !px-2.5 text-xs shrink-0"
                    >
                      <FileText className="h-3.5 w-3.5" /> 약관
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingPolicy({ policy: p })}
                      aria-label={`${p.product_name} 수정`}
                      className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {byId.has(p.id) && <PolicyAmounts item={byId.get(p.id)!} />}
                <PremiumLinks policy={p} />
                {p.has_number ? (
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
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditingPolicy({ policy: p, focusNumber: true })}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)]/60 px-3 py-2 text-xs text-[var(--text-muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                  >
                    <span>증권번호 미등록</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--accent-text)]">
                      <Plus className="h-3.5 w-3.5" /> 번호 추가
                    </span>
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}

      <EditPolicySheet
        target={editingPolicy}
        onClose={() => setEditingPolicy(null)}
        onSaved={(policyId) => {
          setEditingPolicy(null);
          if (policyId) {
            setRevealedNumbers((prev) => {
              const next = { ...prev };
              delete next[policyId];
              return next;
            });
          }
          void invalidateInsurance(qc);
        }}
      />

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

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="ip-who"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                피보험자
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
              <label
                htmlFor="ip-holder"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                계약자
              </label>
              <OwnerSelect
                id="ip-holder"
                people={people}
                value={policyholderId}
                onChange={setPolicyholderId}
                allowJoint={false}
              />
            </div>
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
            <button type="submit" disabled={createMutation.disabled} className="sb-btn-primary">
              {createMutation.isPending ? "저장 중..." : "계약 저장"}
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}
