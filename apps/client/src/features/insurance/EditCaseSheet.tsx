import { type components } from "@sallimbook/api-client";
import { useToast } from "../../shared/ToastProvider";
import { useHouseholdPeople, OwnerSelect } from "../../shared/OwnerFilterBar";
import { useState, useRef, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { todaySeoul } from "../../shared/format";
import { BottomSheet } from "../../shared/BottomSheet";
import { ErrorBanner } from "../../shared/Skeleton";
import { Trash2 } from "lucide-react";

export function EditCaseSheet({
  item,
  onClose,
  onSaved,
}: {
  item: components["schemas"]["CaseResponse"] | null;
  onClose: () => void;
  onSaved: (deleted?: boolean) => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [title, setTitle] = useState("");
  const [patientId, setPatientId] = useState("");
  const [startOn, setStartOn] = useState("");
  const [endOn, setEndOn] = useState("");
  const [treatmentState, setTreatmentState] = useState<"ongoing" | "ended">("ongoing");
  const [financialState, setFinancialState] = useState<"open" | "settled">("open");
  const [diagnosis, setDiagnosis] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  // List responses intentionally redact diagnosis_note; fetch the detail record before editing
  // so existing diagnosis notes are never wiped out on save.
  const detailQuery = useQuery({
    queryKey: ["insurance", "case", item?.id, item?.version],
    enabled: Boolean(item?.id),
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/cases/{case_id}", {
          params: { path: { case_id: item!.id } },
        }),
      ),
  });

  const activeCase = item;
  const detail = detailQuery.data?.version === item?.version ? detailQuery.data : undefined;
  const ready = Boolean(detail) && !detailQuery.isError;
  const hydratedRef = useRef<{ id: string; hasDetail: boolean } | null>(null);

  useEffect(() => {
    if (!item) {
      hydratedRef.current = null;
      return;
    }
    const prev = hydratedRef.current;
    const isNewCase = !prev || prev.id !== item.id;
    const justLoadedDetail = Boolean(detail) && (!prev || !prev.hasDetail);
    if (isNewCase) {
      const src = detail ?? item;
      setTitle(src.title);
      setPatientId(src.patient_member_id);
      setStartOn(src.start_on);
      setEndOn(src.end_on ?? "");
      setTreatmentState(src.treatment_state);
      setFinancialState(src.financial_state);
      setDiagnosis(src.diagnosis_note ?? "");
      setConfirmDelete(false);
      hydratedRef.current = { id: item.id, hasDetail: Boolean(detail) };
    } else if (justLoadedDetail && detail) {
      setDiagnosis(detail.diagnosis_note ?? "");
      hydratedRef.current = { id: item.id, hasDetail: true };
    }
  }, [item, detail]);

  const saveMutation = useWriteMutation({
    mutationFn: () => {
      if (!activeCase || !ready) throw new Error("최신 사건 정보를 확인해 주세요.");
      const effectiveEndOn = treatmentState === "ended" ? endOn || todaySeoul() : null;
      return apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/cases/{case_id}", {
          params: {
            path: { case_id: activeCase.id },
            header: { "If-Match": `"${activeCase.version}"` },
          },
          body: {
            title: title.trim(),
            patient_member_id: patientId || activeCase.patient_member_id,
            start_on: startOn || activeCase.start_on,
            end_on: effectiveEndOn,
            treatment_state: treatmentState,
            financial_state: financialState,
            diagnosis_note: diagnosis.trim() || null,
            reason: "보험 사건 수정",
          },
        }),
      );
    },
    onSuccess: () => {
      toast("보험 사건을 수정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: () => {
      if (!activeCase || !ready) throw new Error("최신 사건 정보를 확인해 주세요.");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/insurance/cases/{case_id}", {
          params: {
            path: { case_id: activeCase.id },
            header: { "If-Match": `"${activeCase.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("보험 사건을 삭제했어요.");
      onSaved(true);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!item) return null;

  return (
    <BottomSheet open={Boolean(item)} onClose={onClose} title="보험 사건 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (treatmentState === "ended" && !endOn) {
            toast({ message: "치료 종료 시 종료일을 입력해 주세요.", tone: "error" });
            return;
          }
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        {detailQuery.isError ? (
          <ErrorBanner
            message={errorMessageKo(detailQuery.error)}
            onRetry={() => void detailQuery.refetch()}
          />
        ) : detailQuery.data && !ready ? (
          <p role="alert">
            사건이 변경됐어요. 작성한 내용을 확인한 뒤 최신 기록을 다시 열어 주세요.
          </p>
        ) : null}
        <div className="space-y-1">
          <label htmlFor="eic-title" className="text-xs font-semibold text-[var(--text-secondary)]">
            사건 이름 *
          </label>
          <input
            id="eic-title"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="eic-who" className="text-xs font-semibold text-[var(--text-secondary)]">
            진료 대상자
          </label>
          <OwnerSelect
            id="eic-who"
            people={people}
            value={patientId}
            onChange={setPatientId}
            allowJoint={false}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="eic-start"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              시작일 *
            </label>
            <input
              id="eic-start"
              type="date"
              required
              value={startOn}
              onChange={(e) => setStartOn(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="eic-end" className="text-xs font-semibold text-[var(--text-secondary)]">
              종료일 {treatmentState === "ended" ? "*" : "(치료 종료 시)"}
            </label>
            <input
              id="eic-end"
              type="date"
              required={treatmentState === "ended"}
              disabled={treatmentState !== "ended"}
              value={treatmentState === "ended" ? endOn : ""}
              onChange={(e) => setEndOn(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="eic-tr" className="text-xs font-semibold text-[var(--text-secondary)]">
              치료 상태
            </label>
            <select
              id="eic-tr"
              value={treatmentState}
              onChange={(e) => {
                const next = e.target.value as "ongoing" | "ended";
                setTreatmentState(next);
                if (next === "ended" && !endOn) setEndOn(todaySeoul());
                if (next === "ongoing") setEndOn("");
              }}
              className="sb-input"
            >
              <option value="ongoing">치료 중</option>
              <option value="ended">치료 종료</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="eic-fin" className="text-xs font-semibold text-[var(--text-secondary)]">
              정산 상태
            </label>
            <select
              id="eic-fin"
              value={financialState}
              onChange={(e) => setFinancialState(e.target.value as "open" | "settled")}
              className="sb-input"
            >
              <option value="open">정산 진행 중</option>
              <option value="settled">정산 완료</option>
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="eic-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            진단·메모 (선택)
          </label>
          <input
            id="eic-note"
            disabled={!ready}
            placeholder={detailQuery.isLoading ? "진단·메모 불러오는 중..." : undefined}
            value={diagnosis}
            onChange={(e) => setDiagnosis(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmDelete ? (
            <button
              type="button"
              disabled={deleteMutation.disabled || !ready || saveMutation.isPending}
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
            <button
              type="submit"
              disabled={saveMutation.disabled || !ready || deleteMutation.isPending}
              className="sb-btn-primary"
            >
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}
