import { useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import {
  addKrw,
  formatDayKo,
  formatKrw,
  parseKrwBigInt,
  sanitizeKrwInput,
  todaySeoul,
} from "../../shared/format";
import {
  paymentFields,
  PaymentMethodSelect,
  paymentSelection,
  usePaidWith,
} from "../../shared/PaymentMethods";
import { MissingParts, SheetLoading } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import {
  Amount,
  ConfirmButton,
  Fact,
  Facts,
  Field,
  MoneyInput,
  Row,
  Rows,
  SheetFooter,
  Status,
} from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { claimState, VISIT_KIND_KO } from "./caseLabels";
import { ChangedNotice, Notice, SheetSection } from "./parts";
import {
  claimsOptions,
  expenseOptions,
  policiesOptions,
  refreshInsurance,
  refundsOptions,
  useLatest,
  useOpened,
} from "./queries";
import { RefundSheet } from "./ReversePaymentSheet";
import { EditVisitSheet } from "./VisitSheets";

type Schema = components["schemas"];
type Expense = Schema["ExpenseResponse"];

interface ReceiptProps {
  expenseId: string;
  /** What the case page already knows, shown until the receipt itself arrives. */
  item?: Schema["ExpenseListItem"];
  visit?: Schema["MedicalNodeResponse"];
  onClose: () => void;
  onOpenClaim: (claimId: string) => void;
  onClaim: () => void;
}

/** What is open over the receipt, with the receipt as it was at that moment. */
type Over =
  | { kind: "edit" | "refund"; expense: Expense }
  | { kind: "claimed"; claimId: string; policy: string }
  | { kind: "refunded" }
  | { kind: "visit" };

/** One receipt: what was paid with what, what came back, and where it was claimed. */
export function ReceiptSheet({
  onReplaced,
  ...props
}: ReceiptProps & {
  /** Correcting a receipt cancels it and writes a new one, so the sheet has to move along. */
  onReplaced: (expenseId: string) => void;
}) {
  const [over, setOver] = useState<Over | null>(null);
  const back = () => setOver(null);
  return (
    <>
      <ReceiptDetail {...props} onOver={setOver} />
      {over?.kind === "edit" && (
        <EditReceiptSheet
          expense={over.expense}
          onClose={back}
          onReplaced={onReplaced}
          onRemoved={props.onClose}
        />
      )}
      {over?.kind === "refund" && <RefundSheet expense={over.expense} onClose={back} />}
      {over?.kind === "visit" && props.visit && (
        <EditVisitSheet visit={props.visit} onClose={back} onRemoved={props.onClose} />
      )}
      {(over?.kind === "claimed" || over?.kind === "refunded") && (
        <BottomSheet open onClose={back} title="영수증 수정">
          {over.kind === "claimed" ? (
            <Notice
              action={
                <button
                  type="button"
                  className="sb-btn-secondary"
                  onClick={() => props.onOpenClaim(over.claimId)}
                >
                  청구 열기
                </button>
              }
            >
              {over.policy} 청구에 들어 있는 영수증이에요. 고치려면 청구에서 먼저 빼 주세요.
            </Notice>
          ) : (
            <Notice>환불 기록이 있는 영수증이에요. 고치려면 환불 기록을 먼저 지워 주세요.</Notice>
          )}
        </BottomSheet>
      )}
    </>
  );
}

function ReceiptDetail({
  expenseId,
  item,
  visit,
  onClose,
  onOpenClaim,
  onClaim,
  onOver,
}: ReceiptProps & { onOver: (next: Over) => void }) {
  const { query, latest } = useLatest(expenseOptions(expenseId));
  const refunds = useLatest(refundsOptions(expenseId));
  const claims = useQuery(claimsOptions({ expense_id: expenseId }));
  const policies = useQuery(policiesOptions);
  const paidWith = usePaidWith();
  const expense = query.data ?? item;
  const today = todaySeoul();

  if (!expense || expense.cash.state !== "active")
    return (
      <BottomSheet open onClose={onClose} title="영수증">
        {expense ? (
          <p className="py-3 text-[var(--text-secondary)]">지운 영수증이에요.</p>
        ) : (
          <SheetLoading query={query} />
        )}
      </BottomSheet>
    );

  const paid = paidWith(expense.cash);
  const refunded = addKrw((refunds.query.data ?? []).map((row) => row.cash.amount_krw));
  const isRefunded = parseKrwBigInt(refunded) > 0n;
  const left = parseKrwBigInt(expense.cash.amount_krw) - parseKrwBigInt(refunded);
  const cited = claims.data?.items ?? [];
  const ready = Boolean(latest && refunds.latest && claims.data);
  const memos = [...new Set([visit?.note, expense.cash.note].filter(Boolean))];
  const nameOf = (policyId: string) =>
    policies.data?.items.find((row) => row.id === policyId)?.product_name ?? "보험";
  const edit = () => {
    const claim = cited[0];
    if (claim) onOver({ kind: "claimed", claimId: claim.id, policy: nameOf(claim.policy_id) });
    else if (isRefunded) onOver({ kind: "refunded" });
    else if (latest) onOver({ kind: "edit", expense: latest });
  };

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={expense.provider_name || visit?.provider_name || visit?.label || "영수증"}
      subtitle={visit && VISIT_KIND_KO[visit.kind]}
      action={
        <button type="button" className="sb-btn-ghost" disabled={!ready} onClick={edit}>
          수정
        </button>
      }
    >
      <MissingParts queries={[query, refunds.query, claims, policies]} />
      <p className="text-xs text-[var(--text-muted)]">
        {expense.cash.occurred_on
          ? `${formatDayKo(expense.cash.occurred_on, today)}에 결제했어요`
          : "결제한 날을 적지 않았어요"}
      </p>
      <p className="pb-3 text-2xl font-bold tracking-tight tabular-nums">
        {formatKrw(expense.cash.amount_krw)}
      </p>

      <Facts>
        {isRefunded && <Fact label="환불을 뺀 금액">{formatKrw(left)}</Fact>}
        <Fact label="결제수단">
          {paid ? (
            <Link to={paid.to} className="sb-inline-btn">
              {paid.name}
            </Link>
          ) : (
            "정하지 않음"
          )}
        </Fact>
        {expense.gross_medical_krw && (
          <Fact label="전체 진료비">{formatKrw(expense.gross_medical_krw)}</Fact>
        )}
        {expense.public_coverage_krw && (
          <Fact label="건강보험 부담금">{formatKrw(expense.public_coverage_krw)}</Fact>
        )}
        {expense.receipt_reference && <Fact label="영수증 번호">{expense.receipt_reference}</Fact>}
        {memos.map((memo) => (
          <Fact key={memo} label="메모">
            <span className="whitespace-pre-line">{memo}</span>
          </Fact>
        ))}
        {query.data?.lines.map((line) => (
          <Fact key={line.id} label={line.label}>
            {formatKrw(line.amount_krw)}
          </Fact>
        ))}
      </Facts>

      {claims.data && (cited.length > 0 || left > 0n) && (
        <SheetSection title="보험 청구">
          {cited.length > 0 ? (
            <Rows>
              {cited.map((claim) => {
                const state = claimState(claim);
                return (
                  <Row
                    key={claim.id}
                    title={nameOf(claim.policy_id)}
                    sub={[
                      claim.submitted_on && `${formatDayKo(claim.submitted_on, today)} 청구`,
                      <Status key="state" tone={state.tone}>
                        {state.label}
                      </Status>,
                    ]}
                    onOpen={() => onOpenClaim(claim.id)}
                    chevron
                  />
                );
              })}
            </Rows>
          ) : (
            <div className="flex items-center justify-between gap-3 py-1">
              <p className="text-[var(--text-muted)]">아직 청구하지 않은 영수증이에요.</p>
              <button type="button" className="sb-btn-secondary shrink-0" onClick={onClaim}>
                청구하기
              </button>
            </div>
          )}
        </SheetSection>
      )}

      {isRefunded && (
        <SheetSection title="환불">
          <Rows>
            {refunds.query.data?.map((refund) => (
              <ReversedRow
                key={refund.id}
                kind="refund"
                item={refund}
                name="환불받은 돈"
                disabled={!refunds.latest}
              />
            ))}
          </Rows>
        </SheetSection>
      )}

      <div className="mt-4 -ml-2.5 flex flex-wrap">
        <button
          type="button"
          className="sb-btn-ghost"
          disabled={!ready}
          onClick={() => latest && onOver({ kind: "refund", expense: latest })}
        >
          환불 기록
        </button>
        {visit && (
          <button type="button" className="sb-btn-ghost" onClick={() => onOver({ kind: "visit" })}>
            진료 정보 수정
          </button>
        )}
      </div>
    </BottomSheet>
  );
}

/** One refund or return, which can be taken back when it was written by mistake. */
export function ReversedRow({
  kind,
  item,
  name,
  disabled,
}: {
  kind: "refund" | "return";
  item: Schema["RefundResponse"] | Schema["ReturnResponse"];
  name: string;
  /** While the list is being read again, its versions may be old. */
  disabled: boolean;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const remove = useWriteMutation({
    mutationFn: () => {
      const init = {
        params: {
          path: { resource_id: item.id },
          header: { "If-Match": `"${item.version}"`, "Idempotency-Key": newIdempotencyKey() },
        },
        body: { reason: "잘못 적은 기록 삭제" },
      };
      return apiCall(() =>
        kind === "refund"
          ? apiClient.POST("/api/v1/insurance/medical-refunds/{resource_id}/void", init)
          : apiClient.POST("/api/v1/insurance/returns/{resource_id}/void", init),
      );
    },
    onSuccess: async () => {
      await refreshInsurance(qc);
      toast(`${name} 기록을 지웠어요.`);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  return (
    <Row
      title={name}
      sub={[
        item.cash.occurred_on && formatDayKo(item.cash.occurred_on),
        // The words the app writes by itself say nothing the title does not.
        !["의료비 환불", "보험사 반환"].includes(item.reason) && item.reason,
      ]}
      amount={<Amount krw={item.cash.amount_krw} />}
      end={
        <ConfirmButton
          label="삭제"
          confirmLabel="정말 삭제"
          pendingLabel="삭제 중..."
          pending={remove.isPending}
          disabled={remove.disabled || disabled}
          onConfirm={() => remove.mutate()}
        />
      }
    />
  );
}

function EditReceiptSheet({
  expense: start,
  onClose,
  onReplaced,
  onRemoved,
}: {
  expense: Expense;
  onClose: () => void;
  onReplaced: (expenseId: string) => void;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [id] = useState(start.id);
  const { opened = start, changed } = useOpened(expenseOptions(id), start);
  const [amount, setAmount] = useState(() => sanitizeKrwInput(opened.cash.amount_krw));
  const [occurredOn, setOccurredOn] = useState(opened.cash.occurred_on ?? todaySeoul());
  const [provider, setProvider] = useState(opened.provider_name ?? "");
  const [payment, setPayment] = useState(() => paymentSelection(opened.cash));
  const [note, setNote] = useState(opened.cash.note ?? "");
  const [lines, setLines] = useState(() =>
    opened.lines.map(({ id: lineId, label, detail_type, amount_krw }) => ({
      id: lineId,
      label,
      detail_type,
      amount_krw,
    })),
  );
  const lineSum = addKrw(lines.map((line) => line.amount_krw));
  const matches = lines.length === 0 || (lines.every((l) => l.amount_krw) && lineSum === amount);
  const params = () => ({
    path: { resource_id: opened.id },
    header: { "If-Match": `"${opened.version}"`, "Idempotency-Key": newIdempotencyKey() },
  });

  const save = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/medical-expenses/{resource_id}/correct", {
          params: params(),
          body: {
            case_id: opened.case_id,
            node_id: opened.node_id,
            amount_krw: amount,
            occurred_on: occurredOn,
            provider_name: provider.trim() || null,
            note: note.trim() || null,
            receipt_reference: opened.receipt_reference,
            gross_medical_krw: opened.gross_medical_krw,
            public_coverage_krw: opened.public_coverage_krw,
            ...paymentFields(payment),
            lines: lines.map(({ label, detail_type, amount_krw }) => ({
              label,
              detail_type,
              amount_krw,
            })),
            reason: "의료비 정정",
          },
        }),
      ),
    onSuccess: async (replacement) => {
      onReplaced(replacement.id);
      await refreshInsurance(qc);
      toast("영수증을 고쳤어요.");
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const remove = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/medical-expenses/{resource_id}/void", {
          params: params(),
          body: { reason: "의료비 기록 취소" },
        }),
      ),
    onSuccess: () => {
      toast("영수증을 지웠어요.");
      onRemoved();
      void refreshInsurance(qc);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const outdated = changed && !save.isPending && !save.isSuccess;
  const busy = save.disabled || remove.disabled || outdated;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="영수증 수정"
      footer={
        <SheetFooter
          formId="receipt-edit"
          submitLabel="저장"
          pending={save.isPending}
          disabled={busy || !matches || parseKrwBigInt(amount) <= 0n}
        />
      }
    >
      <form
        id="receipt-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {outdated && <ChangedNotice what="영수증이" />}
        <div className="grid grid-cols-2 gap-3">
          <Field label="낸 금액" htmlFor="ex-amt">
            <MoneyInput id="ex-amt" required value={amount} onChange={setAmount} />
          </Field>
          <Field label="결제한 날" htmlFor="ex-dt">
            <input
              id="ex-dt"
              type="date"
              required
              max={todaySeoul()}
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
              className="sb-input"
            />
          </Field>
        </div>
        <Field label="병원이나 약국 이름" htmlFor="ex-prov">
          <input
            id="ex-prov"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            className="sb-input"
          />
        </Field>
        <PaymentMethodSelect value={payment} onChange={setPayment} />
        <Field label="메모" htmlFor="ex-note" optional>
          <input
            id="ex-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </Field>
        {lines.length > 0 && (
          <fieldset className="min-w-0 space-y-3">
            <legend className="font-semibold text-[var(--text)]">세부 명세</legend>
            {lines.map((line, index) => (
              <Field key={line.id} label={line.label} htmlFor={`ex-line-${index}`}>
                <MoneyInput
                  id={`ex-line-${index}`}
                  required
                  value={line.amount_krw}
                  onChange={(value) =>
                    setLines((prev) =>
                      prev.map((row) => (row.id === line.id ? { ...row, amount_krw: value } : row)),
                    )
                  }
                />
              </Field>
            ))}
            {!matches && (
              <p role="alert" className="text-[var(--danger)]">
                명세를 더하면 {formatKrw(lineSum)}이에요. 낸 금액과 같게 맞춰 주세요.
              </p>
            )}
          </fieldset>
        )}
      </form>
      <div className="mt-3 border-t border-[var(--border)] pt-2">
        <div className="-ml-2.5 flex flex-wrap">
          <ConfirmButton
            label="삭제"
            confirmLabel="정말 삭제"
            pendingLabel="삭제 중..."
            pending={remove.isPending}
            disabled={busy}
            onConfirm={() => remove.mutate()}
          />
        </div>
      </div>
    </BottomSheet>
  );
}
