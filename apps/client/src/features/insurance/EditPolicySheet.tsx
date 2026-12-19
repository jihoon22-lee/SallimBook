import { type components } from "@sallimbook/api-client";
import { useToast } from "../../shared/ToastProvider";
import { useHouseholdPeople, OwnerSelect } from "../../shared/OwnerFilterBar";
import { useState, useRef, useEffect } from "react";
import { todaySeoul, formatKrwInputDisplay, sanitizeKrwInput } from "../../shared/format";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { Trash2 } from "lucide-react";

export function EditPolicySheet({
  target,
  onClose,
  onSaved,
}: {
  target: {
    policy: components["schemas"]["PolicyResponse"];
    focusNumber?: boolean;
  } | null;
  onClose: () => void;
  onSaved: (policyId?: string) => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const policy = target?.policy ?? null;

  const [insurer, setInsurer] = useState("");
  const [productName, setProductName] = useState("");
  const [insuredId, setInsuredId] = useState("");
  const [policyholderId, setPolicyholderId] = useState("");
  const [coverageStart, setCoverageStart] = useState("");
  const [coverageEnd, setCoverageEnd] = useState("");
  const [paidBefore, setPaidBefore] = useState("");
  const [paidThrough, setPaidThrough] = useState("");
  const [policyNumber, setPolicyNumber] = useState("");
  const [clearNumber, setClearNumber] = useState(false);
  const [note, setNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const numberInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!policy) return;
    setInsurer(policy.insurer);
    setProductName(policy.product_name);
    setInsuredId(policy.insured_member_id ?? "");
    setPolicyholderId(policy.policyholder_member_id ?? "");
    setCoverageStart(policy.coverage_start ?? todaySeoul());
    setCoverageEnd(policy.coverage_end ?? "");
    setPaidBefore(policy.premium_paid_before_krw ?? "");
    setPaidThrough(policy.premium_paid_through ?? "");
    setPolicyNumber("");
    setClearNumber(false);
    setNote(policy.note ?? "");
    setConfirmDelete(false);
    if (target?.focusNumber) {
      queueMicrotask(() => numberInputRef.current?.focus());
    }
  }, [policy, target?.focusNumber]);

  const saveMutation = useWriteMutation({
    mutationFn: () => {
      if (!policy) throw new Error("missing policy");
      const body: components["schemas"]["PolicyPatch"] = {
        insurer: insurer.trim(),
        product_name: productName.trim(),
        insured_member_id: insuredId || null,
        policyholder_member_id: policyholderId || null,
        coverage_start: coverageStart || undefined,
        coverage_end: coverageEnd || null,
        premium_paid_before_krw: paidBefore || null,
        premium_paid_through: paidThrough || null,
        note: note.trim() || null,
      };
      if (clearNumber) {
        body.policy_number = null;
      } else if (policyNumber.trim()) {
        body.policy_number = policyNumber.trim();
      }
      return apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/policies/{policy_id}", {
          params: {
            path: { policy_id: policy.id },
            header: { "If-Match": `"${policy.version}"` },
          },
          body,
        }),
      );
    },
    onSuccess: () => {
      toast("보험 계약을 수정했어요.");
      onSaved(policy?.id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: () => {
      if (!policy) throw new Error("missing policy");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/insurance/policies/{policy_id}", {
          params: {
            path: { policy_id: policy.id },
            header: { "If-Match": `"${policy.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("보험 계약을 삭제했어요.");
      onSaved(policy?.id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!policy) return null;

  return (
    <BottomSheet open={Boolean(policy)} onClose={onClose} title="보험 계약 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="eip-num" className="text-xs font-semibold text-[var(--text-secondary)]">
            증권번호{" "}
            {policy.has_number ? "(새 번호 입력 시 교체 · 암호화)" : "(추가 · 서버 암호화 저장)"}
          </label>
          <input
            ref={numberInputRef}
            id="eip-num"
            disabled={clearNumber}
            value={policyNumber}
            onChange={(e) => setPolicyNumber(e.target.value)}
            placeholder={
              policy.has_number
                ? `현재: ${policy.masked_number ?? "저장됨"} (비워두면 유지)`
                : "예: 1234-5678-9012"
            }
            className="sb-input font-mono tabular-nums"
          />
          {policy.has_number && (
            <label className="mt-1 flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <input
                type="checkbox"
                checked={clearNumber}
                onChange={(e) => {
                  setClearNumber(e.target.checked);
                  if (e.target.checked) setPolicyNumber("");
                }}
                className="h-3.5 w-3.5 accent-[var(--danger)]"
              />
              <span>저장된 증권번호 지우기</span>
            </label>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="eip-co" className="text-xs font-semibold text-[var(--text-secondary)]">
            보험사 *
          </label>
          <input
            id="eip-co"
            required
            value={insurer}
            onChange={(e) => setInsurer(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="eip-who" className="text-xs font-semibold text-[var(--text-secondary)]">
              피보험자
            </label>
            <OwnerSelect
              id="eip-who"
              people={people}
              value={insuredId}
              onChange={setInsuredId}
              allowJoint={false}
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="eip-holder"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              계약자
            </label>
            <OwnerSelect
              id="eip-holder"
              people={people}
              value={policyholderId}
              onChange={setPolicyholderId}
              allowJoint={false}
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="eip-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            상품명 *
          </label>
          <input
            id="eip-name"
            required
            value={productName}
            onChange={(e) => setProductName(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="eip-start"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              보장 시작일
            </label>
            <input
              id="eip-start"
              type="date"
              value={coverageStart}
              onChange={(e) => setCoverageStart(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="eip-end" className="text-xs font-semibold text-[var(--text-secondary)]">
              보장 종료일 (선택)
            </label>
            <input
              id="eip-end"
              type="date"
              value={coverageEnd}
              onChange={(e) => setCoverageEnd(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold">지출 계획 등록 전 납입액 (선택)</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs">
              누적 납입액 (원)
              <input
                className="sb-input mt-1"
                inputMode="numeric"
                required={!!paidThrough}
                value={formatKrwInputDisplay(paidBefore)}
                onChange={(e) => setPaidBefore(sanitizeKrwInput(e.target.value))}
              />
            </label>
            <label className="text-xs">
              납입 기준일
              <input
                className="sb-input mt-1"
                type="date"
                max={todaySeoul()}
                required={!!paidBefore}
                value={paidThrough}
                onChange={(e) => setPaidThrough(e.target.value)}
              />
            </label>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            기준일 다음 달부터 연결한 계획으로 납입액을 추정해요.
          </p>
        </fieldset>
        <div className="space-y-1">
          <label htmlFor="eip-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="eip-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmDelete ? (
            <button
              type="button"
              disabled={deleteMutation.disabled}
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
            <button type="submit" disabled={saveMutation.disabled} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}
