import { useToast } from "../../shared/ToastProvider";
import { useHouseholdPeople, OwnerSelect } from "../../shared/OwnerFilterBar";
import { useState, useEffect } from "react";
import { type components } from "@sallimbook/api-client";
import {
  currentMonthSeoul,
  sanitizeKrwInput,
  todaySeoul,
  formatKrwInputDisplay,
  addDaysIso,
} from "../../shared/format";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { paymentFields, PaymentMethodSelect, paymentSelection } from "../../shared/PaymentMethods";
import { BottomSheet } from "../../shared/BottomSheet";
import { ECONOMIC_KO } from "./moneyLabels";
import { planAnchor } from "../../shared/household";
import { Trash2 } from "lucide-react";

export function CreateExpensePlanSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("주거·관리비");
  const [amount, setAmount] = useState("");
  const [economicType, setEconomicType] =
    useState<components["schemas"]["PlanCreate"]["economic_type"]>("expense");
  const [frequency, setFrequency] =
    useState<components["schemas"]["PlanCreate"]["frequency"]>("monthly");
  const [dueDay, setDueDay] = useState("25");
  const [annualMonth, setAnnualMonth] = useState(() =>
    String(Number(currentMonthSeoul().slice(5, 7)) || 1),
  );
  const [intervalCount, setIntervalCount] = useState("1");
  const [subjectId, setSubjectId] = useState("");
  const [payment, setPayment] = useState("");

  const mutation = useWriteMutation({
    mutationFn: () => {
      const cleanAmt = sanitizeKrwInput(amount);
      const parsedDay = Number(dueDay);
      const parsedInterval = Math.max(1, Number(intervalCount) || 1);
      const parsedAnnualMonth = Math.min(12, Math.max(1, Number(annualMonth) || 1));
      return apiCall(() =>
        apiClient.POST("/api/v1/expense-plans", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            title: title.trim(),
            category: category.trim() || "생활비",
            amount_mode: cleanAmt ? "fixed" : "variable",
            expected_amount_krw: cleanAmt || null,
            economic_type: economicType,
            frequency,
            interval_count: parsedInterval,
            annual_month: frequency === "annual" ? parsedAnnualMonth : null,
            anchor_date: frequency === "days" ? todaySeoul() : null,
            ...paymentFields(payment),
            plan_kind: "recurring",
            budget_treatment: "included",
            tracking_mode: "plan_only",
            due_day: frequency !== "days" && parsedDay >= 1 && parsedDay <= 31 ? parsedDay : null,
            subject_member_id: subjectId || null,
            effective_from: todaySeoul(),
          },
        }),
      );
    },
    onSuccess: () => {
      setTitle("");
      setAmount("");
      setPayment("");
      setIntervalCount("1");
      setFrequency("monthly");
      setSubjectId("");
      toast("지출 계획을 추가했어요.");
      onCreated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet open={open} onClose={onClose} title="새 지출 계획 추가">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="ep-title" className="text-xs font-semibold text-[var(--text-secondary)]">
            항목 이름 *
          </label>
          <input
            id="ep-title"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="예: 아파트 관리비, 통신비, 적금"
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="ep-cat" className="text-xs font-semibold text-[var(--text-secondary)]">
              카테고리
            </label>
            <input
              id="ep-cat"
              required
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="예: 주거·관리비"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="ep-amt" className="text-xs font-semibold text-[var(--text-secondary)]">
              예상 금액 (원)
            </label>
            <input
              id="ep-amt"
              inputMode="numeric"
              value={formatKrwInputDisplay(amount)}
              onChange={(e) => setAmount(sanitizeKrwInput(e.target.value))}
              placeholder="250,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <div className="space-y-1">
            <label htmlFor="ep-eco" className="text-xs font-semibold text-[var(--text-secondary)]">
              성격
            </label>
            <select
              id="ep-eco"
              value={economicType}
              onChange={(e) =>
                setEconomicType(
                  e.target.value as components["schemas"]["PlanCreate"]["economic_type"],
                )
              }
              className="sb-input"
            >
              {Object.entries(ECONOMIC_KO).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="ep-freq" className="text-xs font-semibold text-[var(--text-secondary)]">
              주기
            </label>
            <select
              id="ep-freq"
              value={frequency}
              onChange={(e) => {
                setIntervalCount("1");
                setFrequency(e.target.value as components["schemas"]["PlanCreate"]["frequency"]);
              }}
              className="sb-input"
            >
              <option value="monthly">매월</option>
              <option value="annual">매년</option>
              <option value="days">일 주기</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="ep-day" className="text-xs font-semibold text-[var(--text-secondary)]">
              {frequency === "days" ? "주기(일)" : "납부일"}
            </label>
            {frequency === "days" ? (
              <input
                id="ep-day"
                type="number"
                min={1}
                max={365}
                value={intervalCount}
                onChange={(e) => setIntervalCount(e.target.value)}
                className="sb-input text-center tabular-nums"
              />
            ) : (
              <input
                id="ep-day"
                type="number"
                min={1}
                max={31}
                value={dueDay}
                onChange={(e) => setDueDay(e.target.value)}
                className="sb-input text-center tabular-nums"
              />
            )}
          </div>
        </div>

        {frequency === "annual" && (
          <div className="space-y-1">
            <label
              htmlFor="ep-annual-month"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              연간 납부월
            </label>
            <select
              id="ep-annual-month"
              value={annualMonth}
              onChange={(e) => setAnnualMonth(e.target.value)}
              className="sb-input"
            >
              {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => (
                <option key={m} value={String(m)}>
                  매년 {m}월
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="space-y-1">
          <label htmlFor="ep-owner" className="text-xs font-semibold text-[var(--text-secondary)]">
            대상자
          </label>
          <OwnerSelect id="ep-owner" people={people} value={subjectId} onChange={setSubjectId} />
        </div>
        <PaymentMethodSelect enabled={open} value={payment} onChange={setPayment} />

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "계획 추가"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

export function EditExpensePlanSheet({
  plan,
  onClose,
  onSaved,
}: {
  plan: components["schemas"]["PlanResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const latest = plan?.versions.at(-1);
  const today = todaySeoul();
  const effectiveFrom =
    latest && latest.effective_from >= today
      ? latest.tracking_mode === "scheduled"
        ? addDaysIso(latest.effective_from, 1)
        : latest.effective_from
      : today;

  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [amount, setAmount] = useState("");
  const [economicType, setEconomicType] =
    useState<components["schemas"]["PlanChange"]["economic_type"]>("expense");
  const [frequency, setFrequency] =
    useState<components["schemas"]["PlanChange"]["frequency"]>("monthly");
  const [intervalCount, setIntervalCount] = useState("1");
  const [annualMonth, setAnnualMonth] = useState("1");
  const [dueDay, setDueDay] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const [payment, setPayment] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!latest) return;
    setTitle(latest.title);
    setCategory(latest.category);
    setAmount(latest.expected_amount_krw ?? "");
    setEconomicType(latest.economic_type);
    setFrequency(latest.frequency);
    setIntervalCount(String(latest.interval_count ?? 1));
    setAnnualMonth(
      String(latest.annual_month ?? Number((latest.anchor_date ?? todaySeoul()).slice(5, 7))),
    );
    setDueDay(latest.due_day ? String(latest.due_day) : "");
    setSubjectId(latest.subject_member_id ?? "");
    setPayment(paymentSelection(latest));
    setConfirmDelete(false);
  }, [latest]);

  const saveMutation = useWriteMutation({
    mutationFn: () => {
      if (!plan || !latest) throw new Error("missing plan");
      const cleanAmt = sanitizeKrwInput(amount);
      const parsedDay = Number(dueDay);
      const parsedInterval = Math.max(1, Number(intervalCount) || 1);
      const parsedAnnualMonth = Math.min(12, Math.max(1, Number(annualMonth) || 1));

      return apiCall(() =>
        apiClient.PATCH("/api/v1/expense-plans/{plan_id}", {
          params: {
            path: { plan_id: plan.id },
            header: {
              "If-Match": `"${plan.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            title: title.trim(),
            category: category.trim() || "생활비",
            amount_mode:
              cleanAmt === (latest.expected_amount_krw ?? "")
                ? latest.amount_mode
                : cleanAmt
                  ? "fixed"
                  : "variable",
            expected_amount_krw: cleanAmt || null,
            economic_type: economicType,
            frequency,
            interval_count: parsedInterval,
            plan_kind: frequency === "monthly" ? latest.plan_kind : "recurring",
            budget_treatment: latest.budget_treatment,
            tracking_mode: latest.tracking_mode,
            anchor_date: planAnchor(latest, frequency, parsedAnnualMonth, effectiveFrom, parsedDay),
            annual_month: frequency === "annual" ? parsedAnnualMonth : null,
            ...paymentFields(payment),
            currency_reference: latest.currency_reference ?? null,
            foreign_amount_reference: latest.foreign_amount_reference ?? null,
            loan_asset_id: economicType === "loan" ? (latest.loan_asset_id ?? null) : null,
            note: latest.note ?? null,
            due_day: frequency !== "days" && parsedDay >= 1 && parsedDay <= 31 ? parsedDay : null,
            subject_member_id: subjectId || null,
            effective_from: effectiveFrom,
            reason: "지출 계획 수정",
          },
        }),
      );
    },
    onSuccess: () => {
      toast("지출 계획을 수정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: () => {
      if (!plan) throw new Error("missing plan");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/expense-plans/{plan_id}", {
          params: {
            path: { plan_id: plan.id },
            header: {
              "If-Match": `"${plan.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("지출 계획을 삭제했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!plan || !latest) return null;

  return (
    <BottomSheet open={Boolean(plan)} onClose={onClose} title="지출 계획 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <p className="mb-2 text-xs text-[var(--text-muted)]">
            {latest && latest.effective_from > today
              ? "마지막 적용 예정인 계획을 수정합니다. "
              : ""}
            변경 적용일 {effectiveFrom}
            {latest &&
            latest.interval_count > 1 &&
            latest.frequency !== "days" &&
            frequency === latest.frequency
              ? ` · 기존 주기 ${latest.interval_count}${frequency === "annual" ? "년" : "개월"} 유지`
              : ""}
          </p>
          <label htmlFor="eep-title" className="text-xs font-semibold text-[var(--text-secondary)]">
            항목 이름 *
          </label>
          <input
            id="eep-title"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="eep-cat" className="text-xs font-semibold text-[var(--text-secondary)]">
              카테고리
            </label>
            <input
              id="eep-cat"
              required
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="eep-amt" className="text-xs font-semibold text-[var(--text-secondary)]">
              예상 금액 (원)
            </label>
            <input
              id="eep-amt"
              inputMode="numeric"
              value={formatKrwInputDisplay(amount)}
              onChange={(e) => setAmount(sanitizeKrwInput(e.target.value))}
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <div className="space-y-1">
            <label htmlFor="eep-eco" className="text-xs font-semibold text-[var(--text-secondary)]">
              성격
            </label>
            <select
              id="eep-eco"
              value={economicType}
              onChange={(e) =>
                setEconomicType(
                  e.target.value as components["schemas"]["PlanChange"]["economic_type"],
                )
              }
              className="sb-input"
            >
              {Object.entries(ECONOMIC_KO).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label
              htmlFor="eep-freq"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              주기
            </label>
            <select
              id="eep-freq"
              value={frequency}
              onChange={(e) => {
                setIntervalCount("1");
                setFrequency(e.target.value as components["schemas"]["PlanChange"]["frequency"]);
              }}
              className="sb-input"
            >
              <option value="monthly">매월</option>
              <option value="annual">매년</option>
              <option value="days">일 주기</option>
            </select>
          </div>
          {frequency === "days" ? (
            <div className="space-y-1">
              <label
                htmlFor="eep-int"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                간격 (일)
              </label>
              <input
                id="eep-int"
                type="number"
                min={1}
                max={365}
                value={intervalCount}
                onChange={(e) => setIntervalCount(e.target.value)}
                className="sb-input text-center tabular-nums"
              />
            </div>
          ) : (
            <div className="space-y-1">
              <label
                htmlFor="eep-day"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                납부일
              </label>
              <input
                id="eep-day"
                type="number"
                min={1}
                max={31}
                value={dueDay}
                onChange={(e) => setDueDay(e.target.value)}
                className="sb-input text-center tabular-nums"
              />
            </div>
          )}
        </div>

        {frequency === "annual" && (
          <div className="space-y-1">
            <label
              htmlFor="eep-annual-month"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              연간 납부월 (1~12월)
            </label>
            <input
              id="eep-annual-month"
              type="number"
              min={1}
              max={12}
              value={annualMonth}
              onChange={(e) => setAnnualMonth(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
        )}

        <div className="space-y-1">
          <label htmlFor="eep-owner" className="text-xs font-semibold text-[var(--text-secondary)]">
            대상자
          </label>
          <OwnerSelect id="eep-owner" people={people} value={subjectId} onChange={setSubjectId} />
        </div>
        <PaymentMethodSelect enabled={!!plan} value={payment} onChange={setPayment} />

        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmDelete ? (
            <button
              type="button"
              disabled={deleteMutation.disabled}
              onClick={() => deleteMutation.mutate()}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              {deleteMutation.isPending ? "삭제 중..." : "정말 삭제"}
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
