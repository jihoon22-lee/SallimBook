import { type components } from "@sallimbook/api-client";
import { useToast } from "../../shared/ToastProvider";
import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import {
  sanitizeKrwInput,
  todaySeoul,
  parseKrwBigInt,
  formatKrwInputDisplay,
} from "../../shared/format";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { BottomSheet } from "../../shared/BottomSheet";
import { ErrorBanner } from "../../shared/Skeleton";
import { Trash2 } from "lucide-react";

export function EditPayoutSheet({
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
  const [allocAmounts, setAllocAmounts] = useState<Record<string, string>>({});
  const [occurredOn, setOccurredOn] = useState("");
  const [note, setNote] = useState("");
  const [confirmVoid, setConfirmVoid] = useState(false);

  const detailQuery = useQuery({
    queryKey: ["insurance", "payout-detail", payout?.id, payout?.version],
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
    setAllocAmounts({});
  }, [payout]);

  const ready =
    !!detailQuery.data && detailQuery.data.version === payout?.version && !detailQuery.isError;

  const isMultiAllocation = (detailQuery.data?.allocations.length ?? 0) > 1;

  const correctMutation = useWriteMutation({
    mutationFn: () => {
      const detail = detailQuery.data;
      if (!payout || !detail || !ready) throw new Error("최신 수령 정보를 확인해 주세요.");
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
          const clean = sanitizeKrwInput(allocAmounts[alloc.id] ?? alloc.amount_krw);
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
              "If-Match": `"${payout.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            amount_krw: totalAmt,
            occurred_on: occurredOn || payout.cash.occurred_on || todaySeoul(),
            insurer_note: note.trim() || null,
            account_id: detail.cash.account_id ?? null,
            note: detail.cash.note ?? null,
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

  const voidMutation = useWriteMutation({
    mutationFn: () => {
      if (!payout || !ready) throw new Error("최신 수령 정보를 확인해 주세요.");
      return apiCall(() =>
        apiClient.POST("/api/v1/insurance/payouts/{resource_id}/void", {
          params: {
            path: { resource_id: payout.id },
            header: {
              "If-Match": `"${payout.version}"`,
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
        {detailQuery.isError ? (
          <ErrorBanner
            message={errorMessageKo(detailQuery.error)}
            onRetry={() => void detailQuery.refetch()}
          />
        ) : detailQuery.data && !ready ? (
          <p role="alert">
            수령 기록이 변경됐어요. 작성한 내용을 확인한 뒤 최신 기록을 다시 열어 주세요.
          </p>
        ) : null}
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
                  value={formatKrwInputDisplay(allocAmounts[alloc.id] ?? alloc.amount_krw)}
                  onChange={(e) => {
                    const value = sanitizeKrwInput(e.target.value);
                    setAllocAmounts((prev) => ({ ...prev, [alloc.id]: value }));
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
              disabled={voidMutation.disabled || !ready || correctMutation.isPending}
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
              disabled={correctMutation.disabled || !ready || voidMutation.isPending}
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
