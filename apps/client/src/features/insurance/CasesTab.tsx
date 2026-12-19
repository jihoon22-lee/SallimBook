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
import { useState } from "react";
import { type components } from "@sallimbook/api-client";
import { todaySeoul, formatDateKo, formatKrw } from "../../shared/format";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { invalidateInsurance } from "../../shared/invalidations";
import { PageSkeleton, ErrorBanner, EmptyState, Badge } from "../../shared/Skeleton";
import { Plus, Stethoscope, Pencil, ArrowRight } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { EditCaseSheet } from "./EditCaseSheet";
import { BottomSheet } from "../../shared/BottomSheet";

export function CasesTab({ ownerFilter }: { ownerFilter: OwnerFilterValue }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [params, setParams] = useSearchParams();
  const reviewOnly = params.get("review") === "1";
  const [createOpen, setCreateOpen] = useState(false);
  const [editingCase, setEditingCase] = useState<components["schemas"]["CaseResponse"] | null>(
    null,
  );

  const [title, setTitle] = useState("");
  const [patientId, setPatientId] = useState(member?.member_id ?? "");
  const [startOn, setStartOn] = useState(todaySeoul());
  const [diagnosis, setDiagnosis] = useState("");

  const casesQuery = useQuery({
    queryKey: ["insurance", "cases"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/cases", {
            params: { query: { cursor, limit: 100 } },
          }),
        ),
      ),
  });

  const resolvedPatient = patientId || people?.find((p) => p.active)?.id || member?.member_id || "";

  const createMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/cases", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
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
      void invalidateInsurance(qc);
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

  const matches = (casesQuery.data?.items ?? []).filter((c) =>
    ownerMatches(ownerFilter, c.patient_member_id, "individual"),
  );
  const followUp = matches.filter(
    ({ follow_up: f }) =>
      f &&
      (f.unlinked_expense_count ||
        f.documents_required_count ||
        f.reviewing_count ||
        f.below_decision_count ||
        f.insurance_returned_krw !== "0"),
  );
  const cases = reviewOnly ? followUp : matches;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          className={reviewOnly ? "sb-btn-primary text-xs" : "sb-btn-secondary text-xs"}
          aria-pressed={reviewOnly}
          onClick={() =>
            setParams(
              (previous) => {
                const next = new URLSearchParams(previous);
                if (reviewOnly) next.delete("review");
                else next.set("review", "1");
                return next;
              },
              { replace: true },
            )
          }
        >
          미정산·반환 확인 ({followUp.length})
        </button>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="sb-btn-primary !min-h-10 text-xs"
        >
          <Plus className="h-4 w-4" />새 사건 등록
        </button>
      </div>

      {reviewOnly && (
        <p className="text-xs text-[var(--text-muted)]">
          청구 미연결은 환불 후 금액이 남은 비용이에요. 지급 차액은 결정액과 실제 순수령액을 비교한
          값이에요. 청구 가능 여부와 추가 지급은 보험사에서 확인해 주세요.
        </p>
      )}
      {reviewOnly && cases.length === 0 ? (
        <p className="sb-card p-4 text-sm">현재 확인할 미정산·반환 항목이 없어요.</p>
      ) : cases.length === 0 ? (
        <EmptyState
          icon={<Stethoscope className="h-6 w-6" />}
          title="등록된 보험 사건이 없어요"
          description="병원 진료나 상해·질병 건을 사건으로 만들어 두면 진료·약국 영수증부터 청구·수령까지 한눈에 정산돼요."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {cases.map((c) => (
            <div
              key={c.id}
              className="sb-card p-4 flex flex-col justify-between gap-3 transition-all hover:border-[var(--accent)]/60"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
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
                  <button
                    type="button"
                    onClick={() => setEditingCase(c)}
                    aria-label={`${c.title} 수정`}
                    className="shrink-0 rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </div>
                <Link to={`/insurance/cases/${c.id}`} className="block">
                  <h3 className="mt-2 text-base font-bold text-[var(--text)]">{c.title}</h3>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                    시작일 {formatDateKo(c.start_on)}
                    {c.end_on ? ` ~ ${formatDateKo(c.end_on)}` : ""}
                  </p>
                </Link>
              </div>
              {c.follow_up && (
                <div className="flex flex-wrap gap-1.5">
                  {c.follow_up.unlinked_expense_count > 0 && (
                    <Badge tone="neutral">청구 미연결 {c.follow_up.unlinked_expense_count}건</Badge>
                  )}
                  {c.follow_up.documents_required_count > 0 && (
                    <Badge tone="warning">서류 보완 {c.follow_up.documents_required_count}건</Badge>
                  )}
                  {c.follow_up.reviewing_count > 0 && (
                    <Badge tone="accent">접수·심사 {c.follow_up.reviewing_count}건</Badge>
                  )}
                  {c.follow_up.below_decision_count > 0 && (
                    <Badge tone="warning">지급 차액 {c.follow_up.below_decision_count}건</Badge>
                  )}
                  {c.follow_up.insurance_returned_krw !== "0" && (
                    <Badge tone="neutral">
                      반환 {formatKrw(c.follow_up.insurance_returned_krw)}
                    </Badge>
                  )}
                </div>
              )}
              <Link
                to={`/insurance/cases/${c.id}`}
                className="flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs"
              >
                <span className="text-[var(--text-muted)]">
                  최종 본인부담{" "}
                  <strong className="font-bold text-[var(--text)] tabular-nums">
                    {formatKrw(c.net_burden_krw)}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--accent-text)]">
                  열기 <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </Link>
            </div>
          ))}
        </div>
      )}

      <EditCaseSheet
        item={editingCase}
        onClose={() => setEditingCase(null)}
        onSaved={() => {
          setEditingCase(null);
          void invalidateInsurance(qc);
        }}
      />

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
            <button type="submit" disabled={createMutation.disabled} className="sb-btn-primary">
              {createMutation.isPending ? "등록 중..." : "사건 만들기"}
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}

const TREATMENT_KO: Record<string, string> = {
  ongoing: "치료 중",
  ended: "치료 종료",
};

const FINANCIAL_KO: Record<string, string> = {
  open: "정산 진행 중",
  settled: "정산 완료",
};
