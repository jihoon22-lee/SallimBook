import { useToast } from "../../shared/ToastProvider";
import { useState, useEffect } from "react";
import { type VisitKindValue } from "./caseLabels";
import {
  todaySeoul,
  sanitizeKrwInput,
  formatKrwInputDisplay,
  addKrw,
  parseKrwBigInt,
  formatKrw,
} from "../../shared/format";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { type components } from "@sallimbook/api-client";
import { Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { ErrorBanner } from "../../shared/Skeleton";

export function QuickVisitSheet({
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

  const mutation = useWriteMutation({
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
          <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "한 번에 저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

export function EditNodeSheet({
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

  const saveMutation = useWriteMutation({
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

  const deleteMutation = useWriteMutation({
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

export function EditExpenseSheet({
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
  const [lineChanges, setLineChanges] = useState<Record<string, string>>({});
  const detailQuery = useQuery({
    queryKey: ["insurance", "expense-detail", expense?.id, expense?.version],
    enabled: !!expense,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/medical-expenses/{resource_id}", {
          params: { path: { resource_id: expense!.id } },
        }),
      ),
  });
  const detail = detailQuery.data;
  const lines = (detail?.lines ?? []).map((row) => ({
    label: row.label,
    detail_type: row.detail_type,
    amount_krw: lineChanges[row.id] ?? row.amount_krw,
  }));
  const sum = addKrw(lines.map((row) => row.amount_krw));
  const valid =
    !!detail &&
    detail.version === expense?.version &&
    !detailQuery.isError &&
    (!lines.length || (lines.every((line) => line.amount_krw !== "") && sum === amount));

  useEffect(() => {
    if (!expense) return;
    setAmount(sanitizeKrwInput(expense.cash.amount_krw));
    setOccurredOn(expense.cash.occurred_on ?? todaySeoul());
    setProviderName(expense.provider_name ?? "");
    setNote(expense.cash.note ?? "");
    setConfirmVoid(false);
    setLineChanges({});
  }, [expense]);

  const correctMutation = useWriteMutation({
    mutationFn: () => {
      if (!expense || !detail || !valid) throw new Error("원본 내역과 명세 합계를 확인해 주세요.");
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
            receipt_reference: detail.receipt_reference,
            gross_medical_krw: detail.gross_medical_krw,
            public_coverage_krw: detail.public_coverage_krw,
            account_id: detail.cash.account_id,
            card_id: detail.cash.card_id,
            lines,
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

  const voidMutation = useWriteMutation({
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
        {detailQuery.isError ? (
          <ErrorBanner
            message={errorMessageKo(detailQuery.error)}
            onRetry={() => void detailQuery.refetch()}
          />
        ) : !detail ? (
          <p role="status">원본 내역 확인 중…</p>
        ) : detail.version !== expense.version ? (
          <p role="alert">기록이 변경됐어요. 닫고 최신 내역을 다시 불러와 주세요.</p>
        ) : null}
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
        {!!detail?.lines.length && (
          <fieldset className="space-y-2 rounded-xl border border-[var(--border)] p-3">
            <legend className="text-sm font-bold">세부 명세 · {formatKrw(sum)}</legend>
            {detail.lines.map((row) => (
              <label key={row.id} className="block text-xs">
                {row.label}
                <input
                  className="sb-input text-right"
                  required
                  inputMode="numeric"
                  value={formatKrwInputDisplay(lineChanges[row.id] ?? row.amount_krw)}
                  onChange={(e) =>
                    setLineChanges({ ...lineChanges, [row.id]: sanitizeKrwInput(e.target.value) })
                  }
                />
              </label>
            ))}
            {sum !== amount && (
              <p role="alert" className="text-xs">
                결제 금액과 세부 명세 합계를 맞춰 주세요.
              </p>
            )}
          </fieldset>
        )}
        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmVoid ? (
            <button
              type="button"
              disabled={voidMutation.disabled}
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
            <button
              type="submit"
              disabled={correctMutation.disabled || !valid}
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
