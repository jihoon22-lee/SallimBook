import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { PaymentMethodSelect, paymentFields } from "../../shared/PaymentMethods";
import { ErrorBanner, PageSkeleton } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { allPages } from "../../shared/pages";
import {
  formatKrw,
  formatKrwInputDisplay,
  parseKrwBigInt,
  sanitizeKrwInput,
  todaySeoul,
} from "../../shared/format";
import { useWriteMutation } from "../../shared/useWriteMutation";

type Schema = components["schemas"];
type Claim = Schema["ClaimListItem"];
type Allocation = Schema["AllocationInput"];
type Policy = Schema["PolicyResponse"];
type Sheet = { onClose: () => void; onSaved: () => void; caseId: string };
const labels = { reimbursement: "실손", fixed: "정액", other: "기타" };

function WonInput({
  value,
  onChange,
  label,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  id?: string;
}) {
  return (
    <label className="block text-xs font-semibold">
      {label}
      <input
        id={id}
        required
        inputMode="numeric"
        className="sb-input mt-1 text-right tabular-nums"
        value={formatKrwInputDisplay(value)}
        onChange={(event) => onChange(sanitizeKrwInput(event.target.value))}
      />
    </label>
  );
}

function AllocationFields({
  row,
  update,
  policies,
  claims,
  caseId,
}: {
  row: Allocation;
  update: (fields: Partial<Allocation>) => void;
  policies: Policy[];
  claims: Claim[];
  caseId: string;
}) {
  const others = useQuery({
    enabled: !!row.case_id && row.case_id !== caseId,
    queryKey: ["insurance", "case-claims", row.case_id],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/claims", {
            params: { query: { case_id: row.case_id, limit: 100, cursor } },
          }),
        ),
      ),
  });
  const available = row.case_id === caseId ? claims : (others.data?.items ?? []);
  const policyName = (id: string) => policies.find((p) => p.id === id)?.product_name ?? "계약";
  return (
    <>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="min-w-0 text-xs font-medium">
          지급 유형
          <select
            className="sb-input mt-1"
            value={row.benefit_type}
            onChange={(e) => update({ benefit_type: e.target.value as Allocation["benefit_type"] })}
          >
            {Object.entries(labels).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 text-xs font-medium">
          보험계약
          <select
            className="sb-input mt-1"
            value={row.policy_id ?? ""}
            onChange={(e) => update({ policy_id: e.target.value || null, claim_id: null })}
          >
            <option value="">미연결</option>
            {policies.map((p) => (
              <option key={p.id} value={p.id}>
                {p.insurer} · {p.product_name}
              </option>
            ))}
            {row.policy_id && !policies.some((p) => p.id === row.policy_id) && (
              <option value={row.policy_id}>현재 연결된 계약</option>
            )}
          </select>
        </label>
      </div>
      {row.case_id !== caseId && others.isError && (
        <ErrorBanner message={errorMessageKo(others.error)} onRetry={() => void others.refetch()} />
      )}
      {available.length > 0 && (
        <label className="block text-xs font-medium">
          연결할 청구
          <select
            className="sb-input mt-1"
            value={row.claim_id ?? ""}
            onChange={(e) => {
              const c = available.find((item) => item.id === e.target.value);
              update({ claim_id: c?.id ?? null, policy_id: c?.policy_id ?? row.policy_id ?? null });
            }}
          >
            <option value="">청구 없이 수령</option>
            {available.map((c, index) => (
              <option key={c.id} value={c.id}>
                {index + 1}. {policyName(c.policy_id)} · {c.submitted_on ?? "미제출"} ·{" "}
                {formatKrw(c.decided_krw ?? c.requested_krw)}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

export function RecordPayoutSheet({
  claim,
  caseId,
  claims,
  policies,
  onClose,
  onSaved,
}: Sheet & { claim: Claim | null; claims: Claim[]; policies: Policy[] }) {
  const { toast } = useToast();
  const balance =
    parseKrwBigInt(claim?.decided_krw ?? claim?.requested_krw) -
    parseKrwBigInt(claim?.net_received_krw);
  const initial = balance > 0n ? String(balance) : "";
  const [amount, setAmount] = useState(initial);
  const [date, setDate] = useState(todaySeoul);
  const [note, setNote] = useState("");
  const [payment, setPayment] = useState("");
  const [rows, setRows] = useState<Allocation[]>([
    {
      case_id: caseId,
      claim_id: claim?.id ?? null,
      policy_id: claim?.policy_id ?? null,
      benefit_type: "reimbursement",
      amount_krw: initial,
    },
  ]);
  const split = rows.length > 1;
  const cases = useQuery({
    enabled: split,
    queryKey: ["insurance", "cases"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/cases", { params: { query: { cursor, limit: 100 } } }),
        ),
      ),
  });
  const allocations = split ? rows : rows.map((row) => ({ ...row, amount_krw: amount }));
  const sum = allocations.reduce((value, row) => value + parseKrwBigInt(row.amount_krw), 0n);
  const remaining = parseKrwBigInt(amount) - sum;
  const valid =
    remaining === 0n &&
    allocations.every((row) => row.case_id && parseKrwBigInt(row.amount_krw) > 0n);
  const mutation = useWriteMutation({
    mutationFn: () => {
      if (!valid) throw new Error("입금액과 배분 합계를 확인해 주세요.");
      return apiCall(() =>
        apiClient.POST("/api/v1/insurance/payouts", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            amount_krw: amount,
            occurred_on: date,
            account_id: paymentFields(payment).account_id,
            insurer_note: note.trim() || null,
            allocations,
          },
        }),
      );
    },
    onSuccess: onSaved,
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  return (
    <BottomSheet
      open
      onClose={onClose}
      title="보험금 수령 기록"
      subtitle="한 번에 입금된 보험금을 사건과 지급 유형별로 나눌 수 있어요."
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) mutation.mutate();
        }}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <WonInput label="수령 금액 (원) *" id="po-amt" value={amount} onChange={setAmount} />
          <label className="text-xs font-semibold">
            입금일 *
            <input
              className="sb-input mt-1"
              type="date"
              required
              max={todaySeoul()}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
        </div>
        <PaymentMethodSelect accountOnly label="입금 계좌" value={payment} onChange={setPayment} />
        {split && cases.isError && (
          <ErrorBanner message={errorMessageKo(cases.error)} onRetry={() => void cases.refetch()} />
        )}
        {rows.map((row, i) => {
          const update = (fields: Partial<Allocation>) =>
            setRows((previous) => previous.map((r, j) => (i === j ? { ...r, ...fields } : r)));
          return (
            <fieldset key={i} className="sb-card-subtle min-w-0 space-y-2 p-3">
              <legend className="text-sm font-bold">
                {i === 0 ? "현재 사건" : "배분 " + (i + 1)}
              </legend>
              {i > 0 && (
                <div className="flex items-end gap-2">
                  <label className="min-w-0 flex-1 text-xs">
                    배분할 사건
                    <select
                      className="sb-input mt-1"
                      required
                      value={row.case_id}
                      onChange={(e) =>
                        update({ case_id: e.target.value, claim_id: null, policy_id: null })
                      }
                    >
                      <option value="">사건 선택</option>
                      {cases.data?.items.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title} · {c.start_on}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="sb-btn-ghost text-xs"
                    onClick={() => setRows(rows.filter((_, j) => j !== i))}
                  >
                    삭제
                  </button>
                </div>
              )}
              <AllocationFields
                row={row}
                update={update}
                policies={policies}
                claims={claims}
                caseId={caseId}
              />
              {split && (
                <WonInput
                  label={`배분액 ${i + 1} (원)`}
                  value={row.amount_krw}
                  onChange={(value) => update({ amount_krw: value })}
                />
              )}
            </fieldset>
          );
        })}
        <button
          type="button"
          disabled={rows.length >= 200}
          className="sb-btn-secondary text-xs"
          onClick={() =>
            setRows([
              ...allocations,
              {
                case_id: "",
                benefit_type: "reimbursement",
                amount_krw: remaining > 0n ? String(remaining) : "",
              },
            ])
          }
        >
          사건·지급 유형 추가
        </button>
        {split && (
          <p role="status" className="text-xs">
            배분 합계 {formatKrw(sum)} · {remaining < 0n ? "초과" : "남은 금액"}{" "}
            {formatKrw(remaining < 0n ? -remaining : remaining)}
          </p>
        )}
        <label className="block text-xs">
          메모 (선택)
          <input className="sb-input mt-1" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={!valid || mutation.disabled} className="sb-btn-primary">
            {mutation.isPending ? "저장 중…" : "수령 완료 저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

export type ReverseTarget =
  | { kind: "refund"; item: Schema["ExpenseListItem"] }
  | { kind: "return"; item: Schema["PayoutListItem"] };
export function ReversePaymentSheet({
  target,
  caseId,
  onClose,
  onSaved,
}: Sheet & { target: ReverseTarget }) {
  const { toast } = useToast();
  const [selected, setSelected] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todaySeoul);
  const [note, setNote] = useState("");
  const [payment, setPayment] = useState("");
  const isRefund = target.kind === "refund";
  const label = isRefund ? "의료비 환불" : "보험사 반환";
  const { id, version } = target.item;
  const path = { resource_id: id };
  const history = useQuery({
    queryKey: ["insurance", "reverse", target.kind, id, caseId, version],
    staleTime: 0,
    queryFn: async () => {
      if (isRefund) {
        const res = await allPages((cursor) =>
          apiCall(() =>
            apiClient.GET("/api/v1/insurance/medical-expenses/{resource_id}/refunds", {
              params: { path, query: { cursor } },
            }),
          ),
        );
        return { allocations: [], items: res.items.filter((r) => r.cash.state === "active") };
      }
      const [payout, returns] = await Promise.all([
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/payouts/{resource_id}", { params: { path } }),
        ),
        allPages((cursor) =>
          apiCall(() =>
            apiClient.GET("/api/v1/insurance/payouts/{resource_id}/returns", {
              params: { path, query: { cursor } },
            }),
          ),
        ),
      ]);
      const allocations = payout.allocations.filter((a) => a.case_id === caseId);
      return {
        allocations,
        items: returns.items.filter(
          (r) =>
            r.cash.state === "active" && allocations.some((a) => a.id === r.original_allocation_id),
        ),
      };
    },
  });
  const allocations = history.data?.allocations ?? [];
  const allocation = allocations.find((row) => row.id === selected) ?? allocations[0];
  const previous = (history.data?.items ?? []).filter(
    (row) => !("original_allocation_id" in row) || row.original_allocation_id === allocation?.id,
  );
  const limit =
    parseKrwBigInt(isRefund ? target.item.cash.amount_krw : allocation?.amount_krw) -
    previous.reduce((sum, row) => sum + parseKrwBigInt(row.cash.amount_krw), 0n);
  const valid =
    !!history.data &&
    !history.isError &&
    !history.isFetching &&
    parseKrwBigInt(amount) > 0n &&
    parseKrwBigInt(amount) <= limit;
  const mutation = useWriteMutation({
    mutationFn: () => {
      if (!valid) throw new Error("금액을 확인해 주세요.");
      const params = {
        path,
        header: { "If-Match": `"${version}"`, "Idempotency-Key": newIdempotencyKey() },
      };
      const body = {
        amount_krw: amount,
        occurred_on: date,
        reason: note.trim() || label,
        account_id: paymentFields(payment).account_id,
      };
      if (isRefund)
        return apiCall(() =>
          apiClient.POST("/api/v1/insurance/medical-expenses/{resource_id}/refunds", {
            params,
            body: { ...body, card_id: paymentFields(payment).card_id },
          }),
        );
      if (!allocation) throw new Error("원입금 배분 내역을 확인해 주세요.");
      return apiCall(() =>
        apiClient.POST("/api/v1/insurance/payouts/{resource_id}/returns", {
          params,
          body: { ...body, original_allocation_id: allocation.id },
        }),
      );
    },
    onSuccess: () => {
      toast(label + "을 기록했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  return (
    <BottomSheet open onClose={onClose} title={label}>
      {history.isError ? (
        <ErrorBanner
          message={errorMessageKo(history.error)}
          onRetry={() => void history.refetch()}
        />
      ) : !history.data ? (
        <PageSkeleton />
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) mutation.mutate();
          }}
        >
          {!isRefund && (
            <label className="block text-xs">
              원입금 배분 내역
              <select
                required
                value={allocation?.id ?? ""}
                className="sb-input mt-1"
                onChange={(e) => setSelected(e.target.value)}
              >
                {allocations.map((row, index) => (
                  <option key={row.id} value={row.id}>
                    {index + 1}. {labels[row.benefit_type]} · {formatKrw(row.amount_krw)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {previous.map((row) => (
            <p key={row.id} className="text-xs">
              {row.cash.occurred_on} · {label} {formatKrw(row.cash.amount_krw)}
            </p>
          ))}
          <p className="text-sm font-semibold">
            {label} 가능액 {formatKrw(limit)}
          </p>
          <WonInput label={label + " 금액 (원)"} value={amount} onChange={setAmount} />
          <label className="block text-xs">
            {label}일
            <input
              type="date"
              className="sb-input mt-1"
              required
              min={target.item.cash.occurred_on ?? undefined}
              max={todaySeoul()}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <PaymentMethodSelect
            accountOnly={!isRefund}
            label={isRefund ? "환불 수단" : "출금 계좌"}
            value={payment}
            onChange={setPayment}
          />
          <label className="block text-xs">
            사유 (선택)
            <input
              className="sb-input mt-1"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              닫기
            </button>
            <button disabled={mutation.disabled || !valid} type="submit" className="sb-btn-primary">
              {label} 저장
            </button>
          </div>
        </form>
      )}
    </BottomSheet>
  );
}
