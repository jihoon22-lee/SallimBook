import { useToast } from "../../shared/ToastProvider";
import { useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { useState, useMemo, useEffect } from "react";
import {
  currentMonthSeoul,
  todaySeoul,
  sanitizeKrwInput,
  formatMonthKo,
  formatKrwInputDisplay,
} from "../../shared/format";
import { useWriteMutation } from "../../shared/useWriteMutation";
import {
  apiCall,
  apiClient,
  newIdempotencyKey,
  toApiError,
  errorMessageKo,
} from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { type components } from "@sallimbook/api-client";
import { Trash2 } from "lucide-react";

export function QuickIncomeSheet({
  mode,
  month,
  defaultMemberId,
  onClose,
  onSaved,
}: {
  mode: "actual" | "expected" | null;
  month: string;
  defaultMemberId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [label, setLabel] = useState("월급");
  const [expectedNote, setExpectedNote] = useState("");
  const [amount, setAmount] = useState("");
  const [memberId, setMemberId] = useState(defaultMemberId);

  const memberPeople = useMemo(
    () => (people ?? []).filter((p) => p.active && p.member_id),
    [people],
  );
  const resolvedMemberId = memberId || memberPeople[0]?.member_id || defaultMemberId;
  const defaultOccurredOn = month === currentMonthSeoul() ? todaySeoul() : `${month}-01`;
  const [incomeKind, setIncomeKind] = useState<"salary" | "bonus" | "other_income">("salary");
  const [occurredOn, setOccurredOn] = useState(defaultOccurredOn);
  const [duplicateWarning, setDuplicateWarning] = useState(false);

  useEffect(() => {
    setOccurredOn(month === currentMonthSeoul() ? todaySeoul() : `${month}-01`);
    setDuplicateWarning(false);
  }, [month, mode]);

  const mutation = useWriteMutation<unknown, unknown, boolean>({
    mutationFn: async (ackDuplicate: boolean) => {
      const cleanAmt = sanitizeKrwInput(amount);
      if (mode === "expected") {
        return apiCall(() =>
          apiClient.POST("/api/v1/income-planning/expected", {
            params: { header: { "Idempotency-Key": newIdempotencyKey() } },
            body: {
              member_id: resolvedMemberId,
              label: label.trim() || "월급",
              amount_krw: cleanAmt || null,
              active: true,
              note: expectedNote.trim() || null,
            },
          }),
        );
      }
      const dateStr = occurredOn.trim();
      const derivedMonth = dateStr ? dateStr.slice(0, 7) : month;
      return apiCall(() =>
        apiClient.POST("/api/v1/income", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            member_id: resolvedMemberId,
            kind: incomeKind,
            amount_krw: cleanAmt,
            period_month: derivedMonth,
            date_precision: dateStr ? "day" : "month",
            occurred_on: dateStr || null,
            duplicate_acknowledged: ackDuplicate,
            note: label.trim() || null,
          },
        }),
      );
    },
    onSuccess: () => {
      setAmount("");
      setExpectedNote("");
      setDuplicateWarning(false);
      onSaved();
    },
    onError: (err) => {
      const apiErr = toApiError(err);
      if (apiErr.code === "INCOME_DUPLICATE_SUSPECTED") {
        setDuplicateWarning(true);
        toast({
          message:
            "같은 달에 월 합계와 일별 수입이 겹칠 수 있어요. 별도 수입인지 확인한 뒤 저장해 주세요.",
          tone: "info",
        });
        return;
      }
      toast({ message: errorMessageKo(err), tone: "error" });
    },
  });

  return (
    <BottomSheet
      open={mode !== null}
      onClose={onClose}
      title={mode === "expected" ? "월 예상 수입 추가" : `${formatMonthKo(month)} 실제 수입 기록`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate(duplicateWarning);
        }}
        onChange={() => setDuplicateWarning(false)}
      >
        <fieldset className="min-w-0 space-y-4" disabled={mutation.isPending}>
          <div className="space-y-1">
            <label htmlFor="inc-who" className="text-xs font-semibold text-[var(--text-secondary)]">
              구성원
            </label>
            <select
              id="inc-who"
              value={resolvedMemberId}
              onChange={(e) => setMemberId(e.target.value)}
              className="sb-input"
            >
              {memberPeople.map((p) => (
                <option key={p.id} value={p.member_id ?? p.id}>
                  {p.display_name}
                </option>
              ))}
            </select>
          </div>

          {mode === "actual" && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="inc-kind"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  구분
                </label>
                <select
                  id="inc-kind"
                  value={incomeKind}
                  onChange={(e) =>
                    setIncomeKind(e.target.value as "salary" | "bonus" | "other_income")
                  }
                  className="sb-input"
                >
                  <option value="salary">월급</option>
                  <option value="bonus">상여금</option>
                  <option value="other_income">기타 수입</option>
                </select>
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="inc-date"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  입금일 (선택)
                </label>
                <input
                  id="inc-date"
                  type="date"
                  value={occurredOn}
                  onChange={(e) => setOccurredOn(e.target.value)}
                  className="sb-input"
                />
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label
              htmlFor="inc-label"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              항목명
            </label>
            <input
              id="inc-label"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="예: 월급, 상여금, 부수입"
              className="sb-input"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="inc-amt" className="text-xs font-semibold text-[var(--text-secondary)]">
              금액 (원) *
            </label>
            <input
              id="inc-amt"
              required
              inputMode="numeric"
              value={formatKrwInputDisplay(amount)}
              onChange={(e) => setAmount(sanitizeKrwInput(e.target.value))}
              placeholder="4,500,000"
              className="sb-input text-right tabular-nums"
            />
          </div>

          {mode === "expected" && (
            <label className="block text-xs font-semibold text-[var(--text-secondary)]">
              메모 (선택)
              <input
                className="sb-input mt-1"
                value={expectedNote}
                onChange={(e) => setExpectedNote(e.target.value)}
              />
            </label>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
              {mutation.isPending ? "저장 중..." : duplicateWarning ? "중복 확인 · 저장" : "저장"}
            </button>
          </div>
        </fieldset>
      </form>
    </BottomSheet>
  );
}

export function EditExpectedIncomeSheet({
  item,
  onClose,
  onSaved,
}: {
  item: components["schemas"]["ExpectedResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState("");
  const [memberId, setMemberId] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);

  const memberPeople = useMemo(
    () => (people ?? []).filter((p) => p.active && p.member_id),
    [people],
  );

  useEffect(() => {
    if (!item) return;
    setLabel(item.label);
    setNote(item.note ?? "");
    setAmount(item.amount_krw ?? "");
    setMemberId(item.member_id ?? "");
    setConfirmRemove(false);
  }, [item]);

  const updateMutation = useWriteMutation({
    mutationFn: (active: boolean) => {
      if (!item) throw new Error("missing item");
      const cleanAmt = sanitizeKrwInput(amount);
      return apiCall(() =>
        apiClient.PUT("/api/v1/income-planning/expected/{record_id}", {
          params: {
            path: { record_id: item.id },
            header: {
              "If-Match": `"${item.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            member_id: memberId || item.member_id,
            label: label.trim() || item.label,
            amount_krw: cleanAmt || null,
            active,
            note: note.trim() || null,
            reason: active ? "예상 수입 수정" : "예상 수입 비활성화",
          },
        }),
      );
    },
    onSuccess: (_res, active) => {
      toast(active ? "예상 수입을 수정했어요." : "예상 수입을 삭제(비활성화)했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!item) return null;

  return (
    <BottomSheet open={Boolean(item)} onClose={onClose} title="월 예상 수입 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          updateMutation.mutate(true);
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="eexp-who" className="text-xs font-semibold text-[var(--text-secondary)]">
            구성원
          </label>
          <select
            id="eexp-who"
            value={memberId}
            onChange={(e) => setMemberId(e.target.value)}
            className="sb-input"
          >
            {memberPeople.map((p) => (
              <option key={p.id} value={p.member_id ?? p.id}>
                {p.display_name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="eexp-label"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            항목명 *
          </label>
          <input
            id="eexp-label"
            required
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="eexp-amt" className="text-xs font-semibold text-[var(--text-secondary)]">
            금액 (원)
          </label>
          <input
            id="eexp-amt"
            inputMode="numeric"
            value={formatKrwInputDisplay(amount)}
            onChange={(e) => setAmount(sanitizeKrwInput(e.target.value))}
            className="sb-input text-right tabular-nums"
          />
        </div>

        <label className="block text-xs font-semibold text-[var(--text-secondary)]">
          메모 (선택)
          <input
            id="eexp-note"
            className="sb-input mt-1"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>

        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmRemove ? (
            <button
              type="button"
              disabled={updateMutation.disabled}
              onClick={() => updateMutation.mutate(false)}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              정말 삭제
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmRemove(true)}
              className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
            >
              <Trash2 className="h-3.5 w-3.5" /> 삭제
            </button>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={updateMutation.disabled} className="sb-btn-primary">
              {updateMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

export function EditActualIncomeSheet({
  item,
  onClose,
  onSaved,
}: {
  item: components["schemas"]["IncomeListResponse"]["items"][number] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState("");
  const [occurredOn, setOccurredOn] = useState("");
  const [memberId, setMemberId] = useState("");
  const [confirmVoid, setConfirmVoid] = useState(false);

  const memberPeople = useMemo(
    () => (people ?? []).filter((p) => p.active && p.member_id),
    [people],
  );

  useEffect(() => {
    if (!item) return;
    setNote(item.note ?? "");
    setAmount(item.amount_krw);
    setOccurredOn(item.occurred_on ?? "");
    setMemberId(item.member_id ?? "");
    setConfirmVoid(false);
  }, [item]);

  const saveMutation = useWriteMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing item");
      const trimmedDate = occurredOn.trim();
      return apiCall(() =>
        apiClient.PATCH("/api/v1/income/{record_id}", {
          params: {
            path: { record_id: item.id },
            header: {
              "If-Match": `"${item.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            member_id: memberId || item.member_id || undefined,
            amount_krw: sanitizeKrwInput(amount),
            period_month: trimmedDate ? trimmedDate.slice(0, 7) : item.period_month,
            date_precision: trimmedDate ? "day" : "month",
            occurred_on: trimmedDate || null,
            note: note.trim() || null,
            duplicate_acknowledged: true,
            reason: "수입 기록 수정",
          },
        }),
      );
    },
    onSuccess: () => {
      toast("수입 기록을 수정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const voidMutation = useWriteMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing item");
      return apiCall(() =>
        apiClient.POST("/api/v1/income/{record_id}/void", {
          params: {
            path: { record_id: item.id },
            header: {
              "If-Match": `"${item.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: { reason: "수입 기록 삭제" },
        }),
      );
    },
    onSuccess: () => {
      toast("수입 기록을 취소했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!item) return null;

  return (
    <BottomSheet open={Boolean(item)} onClose={onClose} title="실제 수입 기록 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="eact-who"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              구성원
            </label>
            <select
              id="eact-who"
              value={memberId}
              onChange={(e) => setMemberId(e.target.value)}
              className="sb-input"
            >
              {memberPeople.map((p) => (
                <option key={p.id} value={p.member_id ?? p.id}>
                  {p.display_name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label
              htmlFor="eact-date"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              입금일
            </label>
            <input
              id="eact-date"
              type="date"
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="eact-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            항목명·메모
          </label>
          <input
            id="eact-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="예: 월급, 상여금"
            className="sb-input"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="eact-amt" className="text-xs font-semibold text-[var(--text-secondary)]">
            금액 (원) *
          </label>
          <input
            id="eact-amt"
            required
            inputMode="numeric"
            value={formatKrwInputDisplay(amount)}
            onChange={(e) => setAmount(sanitizeKrwInput(e.target.value))}
            className="sb-input text-right tabular-nums"
          />
        </div>

        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmVoid ? (
            <button
              type="button"
              disabled={voidMutation.disabled}
              onClick={() => voidMutation.mutate()}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              {voidMutation.isPending ? "취소 중..." : "정말 취소"}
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
            <button type="submit" disabled={saveMutation.disabled} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}
