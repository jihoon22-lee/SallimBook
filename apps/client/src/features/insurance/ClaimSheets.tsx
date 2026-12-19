import { type components } from "@sallimbook/api-client";
import { useToast } from "../../shared/ToastProvider";
import { useState, useMemo, type FormEvent, useEffect } from "react";
import {
  todaySeoul,
  addKrw,
  parseKrwBigInt,
  formatDateKo,
  formatKrw,
  sanitizeKrwInput,
  formatKrwInputDisplay,
} from "../../shared/format";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { type ClaimStateValue } from "./caseLabels";

export function CreateClaimSheet({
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

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/claims", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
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
            <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
              {mutation.isPending ? "등록 중..." : "청구 등록"}
            </button>
          </div>
        </form>
      )}
    </BottomSheet>
  );
}

export function EditClaimSheet({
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

  const mutation = useWriteMutation({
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
          <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}
