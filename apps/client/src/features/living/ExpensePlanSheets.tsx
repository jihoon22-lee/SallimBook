import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import {
  addDaysIso,
  currentMonthSeoul,
  formatDayKo,
  sanitizeKrwInput,
  todaySeoul,
} from "../../shared/format";
import { planAnchor } from "../../shared/household";
import { OwnerSelect, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { paymentFields, PaymentMethodSelect, paymentSelection } from "../../shared/PaymentMethods";
import { allAssetsOptions, calendarOptions, expensePlansOptions } from "../../shared/queries";
import { useToast } from "../../shared/ToastProvider";
import { Choice, ConfirmButton, Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { FREQUENCY_KO } from "./moneyLabels";

type Plan = components["schemas"]["PlanResponse"];
type Terms = components["schemas"]["PlanVersionResponse"];

const ECONOMIC: Array<{ value: Terms["economic_type"]; label: string }> = [
  { value: "expense", label: "소비" },
  { value: "loan", label: "대출 상환" },
  { value: "asset_transfer", label: "저축·이체" },
];
const DEFAULT_CATEGORY = "생활비";
const CATEGORIES = ["주거·관리비", "통신비", "보험료", "교육비", "구독료", "교통비", "저축"];

interface Draft {
  title: string;
  amount: string;
  frequency: Terms["frequency"];
  interval: string;
  annualMonth: string;
  dueDay: string;
  payment: string;
  economicType: Terms["economic_type"];
  loanId: string;
  category: string;
  subjectId: string;
  note: string;
  excluded: boolean;
}

function emptyDraft(): Draft {
  return {
    title: "",
    amount: "",
    frequency: "monthly",
    interval: "1",
    annualMonth: String(Number(currentMonthSeoul().slice(5, 7))),
    dueDay: "",
    payment: "",
    economicType: "expense",
    loanId: "",
    category: "",
    subjectId: "",
    note: "",
    excluded: false,
  };
}

function draftOf(terms: Terms): Draft {
  return {
    title: terms.title,
    amount: terms.expected_amount_krw ?? "",
    frequency: terms.frequency,
    interval: String(terms.interval_count),
    annualMonth: String(
      terms.annual_month ?? Number((terms.anchor_date ?? todaySeoul()).slice(5, 7)),
    ),
    dueDay: terms.due_day ? String(terms.due_day) : "",
    payment: paymentSelection(terms),
    economicType: terms.economic_type,
    loanId: terms.loan_asset_id ?? "",
    category: terms.category,
    subjectId: terms.subject_member_id ?? "",
    note: terms.note ?? "",
    excluded: terms.budget_treatment !== "included",
  };
}

/** What both a new plan and a change send. Dates of the schedule are added by each. */
function termsOf(draft: Draft) {
  const day = Number(draft.dueDay);
  const annualMonth = Math.min(12, Math.max(1, Number(draft.annualMonth) || 1));
  return {
    title: draft.title.trim(),
    category: draft.category.trim() || DEFAULT_CATEGORY,
    expected_amount_krw: sanitizeKrwInput(draft.amount) || null,
    frequency: draft.frequency,
    interval_count: Math.max(1, Number(draft.interval) || 1),
    annual_month: draft.frequency === "annual" ? annualMonth : null,
    due_day: draft.frequency !== "days" && day >= 1 && day <= 31 ? day : null,
    ...paymentFields(draft.payment),
    economic_type: draft.economicType,
    loan_asset_id: draft.economicType === "loan" ? draft.loanId || null : null,
    subject_member_id: draft.subjectId || null,
    note: draft.note.trim() || null,
  };
}

export function CreateExpensePlanSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (planId: string) => void;
}) {
  const { toast } = useToast();
  const [draft, setDraft] = useState(emptyDraft);

  const mutation = useWriteMutation({
    mutationFn: () => {
      const terms = termsOf(draft);
      const today = todaySeoul();
      return apiCall(() =>
        apiClient.POST("/api/v1/expense-plans", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            ...terms,
            amount_mode: terms.expected_amount_krw ? "fixed" : "variable",
            anchor_date: terms.frequency === "days" ? today : null,
            plan_kind: "recurring",
            budget_treatment: draft.excluded ? "reference_only" : "included",
            tracking_mode: "plan_only",
            effective_from: today,
          },
        }),
      );
    },
    onSuccess: ({ id }) => {
      toast(`${draft.title.trim()} 지출 계획을 추가했어요.`);
      setDraft(emptyDraft());
      onCreated(id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="지출 계획 추가"
      footer={
        <SheetFooter
          formId="plan-create"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="plan-create"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <PlanFields prefix="ep" draft={draft} onChange={setDraft} />
      </form>
    </BottomSheet>
  );
}

/** Mounted per plan and keeps the version it opened with, so a later change ends in a 409. */
export function EditExpensePlanSheet({
  plan: opened,
  onClose,
  onSaved,
  onRemoved,
}: {
  plan: Plan;
  onClose: () => void;
  onSaved: () => void;
  onRemoved: () => void;
}) {
  const { toast } = useToast();
  const [plan] = useState(opened);
  const latest = plan.versions.at(-1);
  const [draft, setDraft] = useState(() => (latest ? draftOf(latest) : emptyDraft()));
  const today = todaySeoul();
  // Ended from today on, a payment of today would leave the calendar although it was made.
  const calendar = useQuery(calendarOptions(today.slice(0, 7)));
  const paidToday = calendar.data?.items.some(
    (item) => item.rule_id === plan.id && item.checked && item.due_date === today,
  );
  const effectiveFrom =
    latest && latest.effective_from >= today
      ? latest.tracking_mode === "scheduled"
        ? addDaysIso(latest.effective_from, 1)
        : latest.effective_from
      : today;
  const headers = () => ({
    path: { plan_id: plan.id },
    header: { "If-Match": `"${plan.version}"`, "Idempotency-Key": newIdempotencyKey() },
  });
  const onError = (err: unknown) => toast({ message: errorMessageKo(err), tone: "error" });

  const saveMutation = useWriteMutation({
    mutationFn: () => {
      if (!latest) throw new Error("missing plan terms");
      const terms = termsOf(draft);
      return apiCall(() =>
        apiClient.PATCH("/api/v1/expense-plans/{plan_id}", {
          params: headers(),
          body: {
            ...terms,
            amount_mode:
              terms.expected_amount_krw === latest.expected_amount_krw
                ? latest.amount_mode
                : terms.expected_amount_krw
                  ? "fixed"
                  : "variable",
            anchor_date: planAnchor(
              latest,
              terms.frequency,
              terms.annual_month ?? 1,
              effectiveFrom,
              terms.due_day ?? 0,
            ),
            plan_kind: terms.frequency === "monthly" ? latest.plan_kind : "recurring",
            budget_treatment: !draft.excluded
              ? "included"
              : latest.budget_treatment === "included"
                ? "reference_only"
                : latest.budget_treatment,
            tracking_mode: latest.tracking_mode,
            currency_reference: latest.currency_reference ?? null,
            foreign_amount_reference: latest.foreign_amount_reference ?? null,
            effective_from: effectiveFrom,
            reason: "지출 계획 수정",
          },
        }),
      );
    },
    onSuccess: () => {
      toast("지출 계획을 저장했어요.");
      onSaved();
    },
    onError,
  });

  const endMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/expense-plans/{plan_id}/end", {
          params: headers(),
          body: {
            effective_on: paidToday ? addDaysIso(today, 1) : today,
            reason: "지출 계획 종료",
          },
        }),
      ),
    onSuccess: () => {
      toast(
        paidToday
          ? "오늘 낸 것까지 남기고 종료했어요. 목록에서는 내일 빠져요."
          : "지출 계획을 종료했어요. 지난 납부 기록은 남아 있어요.",
      );
      onRemoved();
    },
    onError,
  });

  const deleteMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() => apiClient.DELETE("/api/v1/expense-plans/{plan_id}", { params: headers() })),
    onSuccess: () => {
      toast("지출 계획을 삭제했어요.");
      onRemoved();
    },
    onError,
  });

  if (!latest) return null;
  const busy = saveMutation.disabled || endMutation.disabled || deleteMutation.disabled;
  return (
    <BottomSheet
      open
      onClose={onClose}
      title="지출 계획 수정"
      footer={
        <SheetFooter
          formId="plan-edit"
          submitLabel="저장"
          pending={saveMutation.isPending}
          disabled={busy}
        />
      }
    >
      <form
        id="plan-edit"
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
      >
        <PlanFields prefix="eep" draft={draft} onChange={setDraft} original={latest} />
        <p className="sb-hint mt-3">
          {effectiveFrom === today
            ? "오늘부터 바뀐 내용으로 계산하고, 지난 기록은 그대로 둬요."
            : `${formatDayKo(effectiveFrom, today)}부터 적용할 내용을 고쳐요.`}
        </p>
      </form>
      <div className="mt-3 -ml-2.5 flex flex-wrap border-t border-[var(--border)] pt-2 pl-2.5">
        <ConfirmButton
          label="종료"
          confirmLabel={paidToday ? "내일부터 종료" : "오늘부터 종료"}
          tone="neutral"
          pending={endMutation.isPending}
          disabled={busy}
          onConfirm={() => endMutation.mutate()}
        />
        <ConfirmButton
          label="삭제"
          confirmLabel="정말 삭제"
          pendingLabel="삭제 중..."
          pending={deleteMutation.isPending}
          disabled={busy}
          onConfirm={() => deleteMutation.mutate()}
        />
      </div>
    </BottomSheet>
  );
}

function PlanFields({
  prefix,
  draft,
  onChange,
  original,
}: {
  prefix: string;
  draft: Draft;
  onChange: (next: Draft) => void;
  /** Terms being changed. Their interval stays as it is while the kind of interval does. */
  original?: Terms;
}) {
  const { data: people } = useHouseholdPeople();
  const plans = useQuery(expensePlansOptions);
  const assets = useQuery({ ...allAssetsOptions, enabled: draft.economicType === "loan" });
  const listId = useId();
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const used = (plans.data?.items ?? []).flatMap((plan) => plan.versions.at(-1)?.category ?? []);
  const categories = [...new Set([...used, ...CATEGORIES])];
  const loans = (assets.data?.items ?? []).filter(
    (asset) => asset.kind === "liability" && (!asset.ended_on || asset.id === draft.loanId),
  );
  const kept = original?.frequency === draft.frequency ? original : undefined;
  const longer = kept && kept.frequency !== "days" && kept.interval_count > 1;
  return (
    <div className="space-y-4">
      <Field label="이름" htmlFor={`${prefix}-title`}>
        <input
          id={`${prefix}-title`}
          required
          value={draft.title}
          onChange={(e) => set({ title: e.target.value })}
          placeholder="아파트 관리비"
          className="sb-input"
        />
      </Field>
      <Field
        label="금액"
        htmlFor={`${prefix}-amt`}
        hint="달마다 다르면 비워 두거나 평균을 적어 주세요."
      >
        <MoneyInput
          id={`${prefix}-amt`}
          value={draft.amount}
          onChange={(amount) => set({ amount })}
        />
      </Field>

      <div>
        <div
          className={`grid gap-3 ${draft.frequency === "annual" ? "grid-cols-3" : "grid-cols-2"}`}
        >
          <Field label="주기" htmlFor={`${prefix}-freq`}>
            <select
              id={`${prefix}-freq`}
              value={draft.frequency}
              onChange={(e) => {
                const frequency = e.target.value as Draft["frequency"];
                set({
                  frequency,
                  interval: String(original?.frequency === frequency ? original.interval_count : 1),
                });
              }}
              className="sb-input"
            >
              <option value="monthly">{FREQUENCY_KO.monthly}</option>
              <option value="annual">{FREQUENCY_KO.annual}</option>
              <option value="days">며칠마다</option>
            </select>
          </Field>
          {draft.frequency === "annual" && (
            <Field label="월" htmlFor={`${prefix}-annual-month`}>
              <select
                id={`${prefix}-annual-month`}
                value={draft.annualMonth}
                onChange={(e) => set({ annualMonth: e.target.value })}
                className="sb-input"
              >
                {Array.from({ length: 12 }, (_, idx) => (
                  <option key={idx} value={String(idx + 1)}>
                    {idx + 1}월
                  </option>
                ))}
              </select>
            </Field>
          )}
          {draft.frequency === "days" ? (
            <Field label="며칠마다" htmlFor={`${prefix}-day`}>
              <DayInput
                id={`${prefix}-day`}
                max={365}
                required
                value={draft.interval}
                onChange={(interval) => set({ interval })}
              />
            </Field>
          ) : (
            <Field label="납부일" htmlFor={`${prefix}-day`}>
              <DayInput
                id={`${prefix}-day`}
                max={31}
                value={draft.dueDay}
                onChange={(dueDay) => set({ dueDay })}
              />
            </Field>
          )}
        </div>
        <p className="sb-hint">
          {longer
            ? `${kept.interval_count}${kept.frequency === "annual" ? "년" : "개월"}마다 내는 주기는 그대로 둬요.`
            : draft.frequency === "days"
              ? "오늘을 첫날로 세요."
              : Number(draft.dueDay) > 28
                ? "그 날이 없는 달에는 마지막 날로 계산해요."
                : "납부일을 적으면 납부 일정에 나와요."}
        </p>
      </div>

      <PaymentMethodSelect value={draft.payment} onChange={(payment) => set({ payment })} />

      <Field label="구분">
        <Choice
          label="구분"
          options={ECONOMIC}
          value={draft.economicType}
          onChange={(economicType) => set({ economicType })}
        />
      </Field>
      {draft.economicType === "loan" && loans.length > 0 && (
        <Field label="갚는 대출" htmlFor={`${prefix}-loan`} optional>
          <select
            id={`${prefix}-loan`}
            value={draft.loanId}
            onChange={(e) => set({ loanId: e.target.value })}
            className="sb-input"
          >
            <option value="">정하지 않음</option>
            {loans.map((loan) => (
              <option key={loan.id} value={loan.id}>
                {loan.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="분류" htmlFor={`${prefix}-cat`}>
          <input
            id={`${prefix}-cat`}
            list={listId}
            value={draft.category}
            onChange={(e) => set({ category: e.target.value })}
            placeholder={DEFAULT_CATEGORY}
            className="sb-input"
          />
          <datalist id={listId}>
            {categories.map((category) => (
              <option key={category} value={category} />
            ))}
          </datalist>
        </Field>
        <Field label="대상자" htmlFor={`${prefix}-owner`}>
          <OwnerSelect
            id={`${prefix}-owner`}
            people={people}
            value={draft.subjectId}
            onChange={(subjectId) => set({ subjectId })}
          />
        </Field>
      </div>
      <Field label="메모" htmlFor={`${prefix}-note`} optional>
        <input
          id={`${prefix}-note`}
          value={draft.note}
          onChange={(e) => set({ note: e.target.value })}
          className="sb-input"
        />
      </Field>
      <label className="sb-check !-mt-0.5">
        <input
          type="checkbox"
          checked={draft.excluded}
          onChange={(e) => set({ excluded: e.target.checked })}
        />
        한 달 합계에 넣지 않기
      </label>
    </div>
  );
}

function DayInput({
  id,
  max,
  value,
  onChange,
  required,
}: {
  id: string;
  max: number;
  value: string;
  onChange: (next: string) => void;
  required?: boolean;
}) {
  return (
    <div className="relative">
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        max={max}
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="sb-input pr-9 text-right tabular-nums"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[var(--text-muted)]"
      >
        일
      </span>
    </div>
  );
}
