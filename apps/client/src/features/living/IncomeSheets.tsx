import { useEffect, useState } from "react";
import type { components } from "@sallimbook/api-client";
import {
  apiCall,
  apiClient,
  errorMessageKo,
  newIdempotencyKey,
  toApiError,
} from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import {
  currentMonthSeoul,
  formatMonthShortKo,
  sanitizeKrwInput,
  todaySeoul,
} from "../../shared/format";
import { useToast } from "../../shared/ToastProvider";
import { Choice, ConfirmButton, Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { MemberSelect, useEarners } from "./MemberSelect";

export type Income = components["schemas"]["IncomeListResponse"]["items"][number];
export type ExpectedIncome = components["schemas"]["ExpectedResponse"];

const KINDS = [
  { value: "salary", label: "월급" },
  { value: "bonus", label: "상여금" },
  { value: "other_income", label: "기타" },
] as const;

/** A month's income is dated today while that month runs, otherwise on its first day. */
const firstDate = (month: string) => (month === currentMonthSeoul() ? todaySeoul() : `${month}-01`);

export function CreateIncomeSheet({
  open,
  month,
  defaultMemberId,
  onClose,
  onCreated,
}: {
  open: boolean;
  month: string;
  defaultMemberId: string;
  onClose: () => void;
  onCreated: (recordId: string) => void;
}) {
  const { toast } = useToast();
  const { resolve } = useEarners(defaultMemberId);
  const [memberId, setMemberId] = useState("");
  const [kind, setKind] = useState<(typeof KINDS)[number]["value"]>("salary");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [occurredOn, setOccurredOn] = useState(() => firstDate(month));
  const [duplicate, setDuplicate] = useState(false);

  useEffect(() => {
    setOccurredOn(firstDate(month));
    setDuplicate(false);
  }, [month, open]);

  const mutation = useWriteMutation({
    mutationFn: (acknowledged: boolean) =>
      apiCall(() =>
        apiClient.POST("/api/v1/income", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            member_id: resolve(memberId),
            kind,
            amount_krw: sanitizeKrwInput(amount),
            period_month: occurredOn ? occurredOn.slice(0, 7) : month,
            date_precision: occurredOn ? "day" : "month",
            occurred_on: occurredOn || null,
            duplicate_acknowledged: acknowledged,
            note: name.trim() || null,
          },
        }),
      ),
    onSuccess: ({ id }) => {
      setName("");
      setAmount("");
      setDuplicate(false);
      toast("받은 수입을 적었어요.");
      onCreated(id);
    },
    onError: (err) => {
      if (toApiError(err).code === "INCOME_DUPLICATE_SUSPECTED") setDuplicate(true);
      else toast({ message: errorMessageKo(err), tone: "error" });
    },
  });

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="받은 수입 추가"
      footer={
        <SheetFooter
          formId="income-create"
          submitLabel={duplicate ? "따로 받은 수입으로 저장" : "저장"}
          pending={mutation.isPending}
          disabled={mutation.disabled}
        >
          {duplicate && (
            <p role="alert" className="text-[var(--warning)]">
              같은 달에 비슷한 수입이 이미 있어요. 한 번 더 받은 것이 맞으면 저장해 주세요.
            </p>
          )}
        </SheetFooter>
      }
    >
      <form
        id="income-create"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate(duplicate);
        }}
        onChange={() => setDuplicate(false)}
      >
        <fieldset className="min-w-0 space-y-4" disabled={mutation.isPending}>
          <Field label="구분">
            <Choice
              label="구분"
              options={[...KINDS]}
              value={kind}
              onChange={(next) => {
                setKind(next);
                setDuplicate(false);
              }}
            />
          </Field>
          <Field label="금액" htmlFor="inc-amt">
            <MoneyInput id="inc-amt" required value={amount} onChange={setAmount} />
          </Field>
          <MemberSelect id="inc-who" value={resolve(memberId)} onChange={setMemberId} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="받은 날" htmlFor="inc-date" optional>
              <input
                id="inc-date"
                type="date"
                value={occurredOn}
                onChange={(e) => setOccurredOn(e.target.value)}
                className="sb-input"
              />
            </Field>
            <Field label="이름" htmlFor="inc-label" optional>
              <input
                id="inc-label"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={KINDS.find((item) => item.value === kind)?.label}
                className="sb-input"
              />
            </Field>
          </div>
        </fieldset>
      </form>
    </BottomSheet>
  );
}

/** Mounted per record and keeps the version it opened with, so a later change ends in a 409. */
export function EditIncomeSheet({
  item: opened,
  onClose,
  onSaved,
}: {
  item: Income;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [item] = useState(opened);
  const [memberId, setMemberId] = useState(item.member_id ?? "");
  const [name, setName] = useState(item.note ?? "");
  const [amount, setAmount] = useState(item.amount_krw);
  const [occurredOn, setOccurredOn] = useState(item.occurred_on ?? "");
  const params = () => ({
    path: { record_id: item.id },
    header: { "If-Match": `"${item.version}"`, "Idempotency-Key": newIdempotencyKey() },
  });
  const onError = (err: unknown) => toast({ message: errorMessageKo(err), tone: "error" });

  const saveMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.PATCH("/api/v1/income/{record_id}", {
          params: params(),
          body: {
            member_id: memberId || undefined,
            amount_krw: sanitizeKrwInput(amount),
            period_month: occurredOn ? occurredOn.slice(0, 7) : item.period_month,
            date_precision: occurredOn ? "day" : "month",
            occurred_on: occurredOn || null,
            note: name.trim() || null,
            duplicate_acknowledged: true,
            reason: "수입 기록 수정",
          },
        }),
      ),
    onSuccess: () => {
      toast("받은 수입을 고쳤어요.");
      onSaved();
    },
    onError,
  });

  const voidMutation = useWriteMutation({
    mutationFn: () => voidIncome(item),
    onSuccess: () => {
      toast("받은 수입을 지웠어요.");
      onSaved();
    },
    onError,
  });

  const busy = saveMutation.disabled || voidMutation.disabled;
  return (
    <BottomSheet
      open
      onClose={onClose}
      title="받은 수입 수정"
      footer={
        <SheetFooter
          formId="income-edit"
          submitLabel="저장"
          pending={saveMutation.isPending}
          disabled={busy}
        />
      }
    >
      <form
        id="income-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
      >
        <Field label="금액" htmlFor="eact-amt">
          <MoneyInput id="eact-amt" required value={amount} onChange={setAmount} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="받은 날" htmlFor="eact-date" optional>
            <input
              id="eact-date"
              type="date"
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
              className="sb-input"
            />
          </Field>
          <Field label="이름" htmlFor="eact-note" optional>
            <input
              id="eact-note"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="sb-input"
            />
          </Field>
        </div>
        <MemberSelect id="eact-who" value={memberId} onChange={setMemberId} />
      </form>
      {item.voidable && (
        <div className="mt-3 border-t border-[var(--border)] pt-2">
          <ConfirmButton
            label="삭제"
            confirmLabel="정말 삭제"
            pendingLabel="삭제 중..."
            pending={voidMutation.isPending}
            disabled={busy}
            onConfirm={() => voidMutation.mutate()}
          />
        </div>
      )}
    </BottomSheet>
  );
}

export function CreateExpectedIncomeSheet({
  open,
  defaultMemberId,
  onClose,
  onCreated,
}: {
  open: boolean;
  defaultMemberId: string;
  onClose: () => void;
  onCreated: (recordId: string) => void;
}) {
  const { toast } = useToast();
  const { resolve } = useEarners(defaultMemberId);
  const [memberId, setMemberId] = useState("");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/income-planning/expected", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            member_id: resolve(memberId),
            label: name.trim(),
            amount_krw: sanitizeKrwInput(amount) || null,
            active: true,
            note: note.trim() || null,
          },
        }),
      ),
    onSuccess: ({ id }) => {
      setName("");
      setAmount("");
      setNote("");
      toast("들어올 수입을 추가했어요.");
      onCreated(id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="다달이 들어올 수입 추가"
      footer={
        <SheetFooter
          formId="expected-create"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="expected-create"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <ExpectedFields
          prefix="exp"
          memberId={resolve(memberId)}
          onMember={setMemberId}
          name={name}
          onName={setName}
          amount={amount}
          onAmount={setAmount}
          note={note}
          onNote={setNote}
        />
      </form>
    </BottomSheet>
  );
}

/** Mounted per item and keeps the version it opened with, so a later change ends in a 409. */
export function EditExpectedIncomeSheet({
  item: opened,
  onClose,
  onSaved,
}: {
  item: ExpectedIncome;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [item] = useState(opened);
  const [memberId, setMemberId] = useState(item.member_id);
  const [name, setName] = useState(item.label);
  const [amount, setAmount] = useState(item.amount_krw ?? "");
  const [note, setNote] = useState(item.note ?? "");

  const mutation = useWriteMutation({
    mutationFn: (active: boolean) =>
      apiCall(() =>
        apiClient.PUT("/api/v1/income-planning/expected/{record_id}", {
          params: {
            path: { record_id: item.id },
            header: { "If-Match": `"${item.version}"`, "Idempotency-Key": newIdempotencyKey() },
          },
          body: {
            member_id: memberId,
            label: name.trim() || item.label,
            amount_krw: sanitizeKrwInput(amount) || null,
            active,
            note: note.trim() || null,
            reason: active ? "예상 수입 수정" : "예상 수입 비활성화",
          },
        }),
      ),
    onSuccess: (_res, active) => {
      toast(
        active ? "들어올 수입을 고쳤어요." : "들어올 수입을 지웠어요. 받은 기록은 남아 있어요.",
      );
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="들어올 수입 수정"
      footer={
        <SheetFooter
          formId="expected-edit"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="expected-edit"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate(true);
        }}
      >
        <ExpectedFields
          prefix="eexp"
          memberId={memberId}
          onMember={setMemberId}
          name={name}
          onName={setName}
          amount={amount}
          onAmount={setAmount}
          note={note}
          onNote={setNote}
        />
      </form>
      <div className="mt-3 border-t border-[var(--border)] pt-2">
        <ConfirmButton
          label="삭제"
          confirmLabel="정말 삭제"
          pendingLabel="삭제 중..."
          pending={mutation.isPending}
          disabled={mutation.disabled}
          onConfirm={() => mutation.mutate(false)}
        />
      </div>
    </BottomSheet>
  );
}

function ExpectedFields({
  prefix,
  memberId,
  onMember,
  name,
  onName,
  amount,
  onAmount,
  note,
  onNote,
}: {
  prefix: string;
  memberId: string;
  onMember: (next: string) => void;
  name: string;
  onName: (next: string) => void;
  amount: string;
  onAmount: (next: string) => void;
  note: string;
  onNote: (next: string) => void;
}) {
  return (
    <div className="space-y-4">
      <Field label="이름" htmlFor={`${prefix}-label`}>
        <input
          id={`${prefix}-label`}
          required
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder="월급"
          className="sb-input"
        />
      </Field>
      <Field
        label="한 달 금액"
        htmlFor={`${prefix}-amt`}
        hint="받은 날 이 금액으로 한 번에 기록할 수 있어요."
        optional
      >
        <MoneyInput id={`${prefix}-amt`} value={amount} onChange={onAmount} />
      </Field>
      <MemberSelect id={`${prefix}-who`} value={memberId} onChange={onMember} />
      <Field label="메모" htmlFor={`${prefix}-note`} optional>
        <input
          id={`${prefix}-note`}
          value={note}
          onChange={(e) => onNote(e.target.value)}
          className="sb-input"
        />
      </Field>
    </div>
  );
}

/** For an expected income without an amount: what actually came in. */
export function ReceiveSheet({
  item,
  month,
  onClose,
  onReceive,
  pending,
  disabled,
}: {
  item: ExpectedIncome;
  month: string;
  onClose: () => void;
  onReceive: (amount: string) => void;
  pending: boolean;
  disabled: boolean;
}) {
  const [amount, setAmount] = useState("");
  return (
    <BottomSheet
      open
      onClose={onClose}
      title={item.label}
      subtitle={`${formatMonthShortKo(month)}에 받은 금액`}
      footer={
        <SheetFooter
          formId="receive"
          submitLabel="받은 수입으로 저장"
          pending={pending}
          disabled={disabled}
        />
      }
    >
      <form
        id="receive"
        onSubmit={(e) => {
          e.preventDefault();
          onReceive(sanitizeKrwInput(amount));
        }}
      >
        <MoneyInput
          id="recv-amt"
          label="받은 금액"
          required
          focusOnMount
          value={amount}
          onChange={setAmount}
        />
      </form>
    </BottomSheet>
  );
}

/** Takes back a record. The server keeps it as void, with who did it. */
export function voidIncome(item: Pick<Income, "id" | "version">) {
  return apiCall(() =>
    apiClient.POST("/api/v1/income/{record_id}/void", {
      params: {
        path: { record_id: item.id },
        header: { "If-Match": `"${item.version}"`, "Idempotency-Key": newIdempotencyKey() },
      },
      body: { reason: "수입 기록 삭제" },
    }),
  );
}
