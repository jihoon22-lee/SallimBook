import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { formatKrw, parseKrwBigInt, todaySeoul } from "../../shared/format";
import { paymentFields, PaymentMethodSelect } from "../../shared/PaymentMethods";
import { useToast } from "../../shared/ToastProvider";
import { Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { BENEFIT_KO } from "./caseLabels";
import { SheetLoading } from "./parts";
import { refreshInsurance, refundsOptions, returnsOptions, useLatest } from "./queries";

type Schema = components["schemas"];

/** Money a hospital or pharmacy gave back for one receipt. */
export function RefundSheet({
  expense,
  onClose,
}: {
  expense: Schema["ExpenseListItem"];
  onClose: () => void;
}) {
  const { query, latest } = useLatest(refundsOptions(expense.id));
  const past = query.data ?? [];
  const limit = past.reduce(
    (left, row) => left - parseKrwBigInt(row.cash.amount_krw),
    parseKrwBigInt(expense.cash.amount_krw),
  );
  return (
    <ReversePaymentSheet
      title="환불 기록"
      amountLabel="환불받은 금액"
      dateLabel="환불받은 날"
      methodLabel="환불받은 곳"
      saved="환불을 적었어요."
      reason="의료비 환불"
      since={expense.cash.occurred_on}
      query={query}
      limit={latest && limit}
      onClose={onClose}
      send={({ payment, ...body }) =>
        apiCall(() =>
          apiClient.POST("/api/v1/insurance/medical-expenses/{resource_id}/refunds", {
            params: reverseParams(expense),
            body: { ...body, ...paymentFields(payment) },
          }),
        )
      }
    />
  );
}

/** Money given back to the insurer, taken from the part of the deposit it belongs to. */
export function ReturnSheet({
  payout,
  caseId,
  onClose,
}: {
  payout: Schema["PayoutResponse"];
  /** The case the user came from. Its part of the deposit is offered first. */
  caseId?: string;
  onClose: () => void;
}) {
  const { query, latest } = useLatest(returnsOptions(payout.id));
  const [chosen, setChosen] = useState(
    () => (payout.allocations.find((row) => row.case_id === caseId) ?? payout.allocations[0])?.id,
  );
  const allocation = payout.allocations.find((row) => row.id === chosen);
  const limit = (query.data ?? [])
    .filter((row) => row.original_allocation_id === chosen)
    .reduce(
      (left, row) => left - parseKrwBigInt(row.cash.amount_krw),
      parseKrwBigInt(allocation?.amount_krw),
    );
  const titleOf = (id: string) => payout.cases?.find((row) => row.id === id)?.title ?? "보험 사건";
  return (
    <ReversePaymentSheet
      title="돌려준 보험금 기록"
      amountLabel="보험사에 돌려준 금액"
      dateLabel="돌려준 날"
      methodLabel="보낸 계좌"
      accountOnly
      saved="보험사에 돌려준 돈을 적었어요."
      reason="보험사 반환"
      since={payout.cash.occurred_on}
      query={query}
      limit={latest && allocation && limit}
      onClose={onClose}
      send={({ payment, ...body }) => {
        if (!allocation) throw new Error("돌려준 보험금을 골라 주세요.");
        return apiCall(() =>
          apiClient.POST("/api/v1/insurance/payouts/{resource_id}/returns", {
            params: reverseParams(payout),
            body: {
              ...body,
              account_id: paymentFields(payment).account_id,
              original_allocation_id: allocation.id,
            },
          }),
        );
      }}
    >
      {payout.allocations.length > 1 && (
        <Field label="돌려준 보험금" htmlFor="rv-alloc">
          <select
            id="rv-alloc"
            className="sb-input"
            value={chosen}
            onChange={(e) => setChosen(e.target.value)}
          >
            {payout.allocations.map((row) => (
              <option key={row.id} value={row.id}>
                {titleOf(row.case_id)}, {BENEFIT_KO[row.benefit_type]} {formatKrw(row.amount_krw)}
              </option>
            ))}
          </select>
        </Field>
      )}
    </ReversePaymentSheet>
  );
}

const reverseParams = (source: { id: string; version: number }) => ({
  path: { resource_id: source.id },
  header: { "If-Match": `"${source.version}"`, "Idempotency-Key": newIdempotencyKey() },
});

function ReversePaymentSheet({
  title,
  amountLabel,
  dateLabel,
  methodLabel,
  accountOnly = false,
  saved,
  reason,
  since,
  query,
  limit,
  send,
  onClose,
  children,
}: {
  title: string;
  amountLabel: string;
  dateLabel: string;
  methodLabel: string;
  accountOnly?: boolean;
  saved: string;
  /** Kept with the record when the user writes no reason. */
  reason: string;
  since: string | null;
  query: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown };
  /** What is left to give back, or undefined while that is being read. */
  limit: bigint | undefined;
  send: (body: {
    amount_krw: string;
    occurred_on: string;
    reason: string;
    payment: string;
  }) => Promise<unknown>;
  onClose: () => void;
  children?: ReactNode;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todaySeoul);
  const [payment, setPayment] = useState("");
  const [note, setNote] = useState("");
  const value = parseKrwBigInt(amount);
  const tooMuch = limit !== undefined && value > limit;
  const mutation = useWriteMutation({
    mutationFn: () =>
      send({ amount_krw: amount, occurred_on: date, reason: note.trim() || reason, payment }),
    onSuccess: async () => {
      await refreshInsurance(qc);
      toast(saved);
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  return (
    <BottomSheet
      open
      onClose={onClose}
      title={title}
      footer={
        <SheetFooter
          formId="payment-reverse"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled || limit === undefined || value <= 0n || tooMuch}
        />
      }
    >
      {query.isPending || query.isError ? (
        <SheetLoading query={query} />
      ) : (
        <form
          id="payment-reverse"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
        >
          {children}
          <Field
            label={amountLabel}
            htmlFor="rv-amt"
            hint={
              limit !== undefined &&
              (tooMuch
                ? `${formatKrw(limit)}보다 많이 적을 수 없어요.`
                : `${formatKrw(limit)}까지 적을 수 있어요.`)
            }
          >
            <MoneyInput id="rv-amt" required focusOnMount value={amount} onChange={setAmount} />
          </Field>
          <Field label={dateLabel} htmlFor="rv-dt">
            <input
              id="rv-dt"
              type="date"
              required
              min={since ?? undefined}
              max={todaySeoul()}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="sb-input"
            />
          </Field>
          <PaymentMethodSelect
            accountOnly={accountOnly}
            label={methodLabel}
            value={payment}
            onChange={setPayment}
          />
          <Field label="이유" htmlFor="rv-note" optional>
            <input
              id="rv-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="sb-input"
            />
          </Field>
        </form>
      )}
    </BottomSheet>
  );
}
