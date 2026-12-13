import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  Archive,
  CalendarCheck2,
  CheckCircle2,
  Circle,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  Search,
  Trash2,
  Wallet,
} from "lucide-react";
import {
  ApiError,
  apiCall,
  apiClient,
  errorMessageKo,
  newIdempotencyKey,
  toApiError,
} from "../../platform/api";
import { nativeAuth } from "../../platform/nativeAuth";
import { useAuth } from "../auth/AuthProvider";
import { useMonth } from "../../shared/MonthContext";
import {
  addDaysIso,
  addKrw,
  currentMonthSeoul,
  formatCardPan,
  formatDateKo,
  formatKrw,
  formatKrwInputDisplay,
  formatMaskedCardPan,
  formatMonthKo,
  parseKrwBigInt,
  sanitizeKrwInput,
  todaySeoul,
} from "../../shared/format";
import {
  OwnerFilterBar,
  OwnerSelect,
  ownerMatches,
  personLabel,
  useHouseholdPeople,
} from "../../shared/OwnerFilterBar";
import type { OwnerFilterValue } from "../../shared/OwnerFilterBar";
import { BottomSheet } from "../../shared/BottomSheet";
import { DualBarChart } from "../../shared/Charts";
import { invalidateFinancial } from "../../shared/invalidations";
import { Badge, EmptyState, ErrorBanner, PageSkeleton, SegmentedTabs } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";

const INCOME_KIND_KO: Record<string, string> = {
  salary: "월급",
  bonus: "상여금",
  other_income: "기타 수입",
  income_return: "수입 반환",
  insurance_receipt: "보험금 수령",
  insurance_return: "보험금 반환",
};

type FlowTab = "plans" | "calendar" | "income" | "cards" | "flow";

const ECONOMIC_KO: Record<string, string> = {
  expense: "소비 지출",
  loan: "대출 상환",
  asset_transfer: "저축·연금·이체",
};

const FREQUENCY_KO: Record<string, string> = {
  monthly: "매월",
  annual: "매년",
  days: "일 주기",
};

const CARD_TYPE_KO: Record<string, string> = {
  credit: "신용",
  debit: "체크",
};

export function MoneyFlowPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as FlowTab | null;
  const tab: FlowTab =
    rawTab && ["plans", "calendar", "income", "cards", "flow"].includes(rawTab) ? rawTab : "plans";
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const { member } = useAuth();
  const { month } = useMonth();
  const { data: people } = useHouseholdPeople();

  const handleTabChange = (next: FlowTab) => {
    setSearchParams(next === "plans" ? {} : { tab: next }, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">
          지출·수입·카드
        </h1>
        <p className="text-xs text-[var(--text-muted)]">
          월 지출 계획부터 자동 납부 캘린더, 수입·상여, 카드 정보까지 한곳에서 관리해요.
        </p>
      </div>

      <SegmentedTabs
        value={tab}
        onChange={handleTabChange}
        items={[
          { id: "plans", label: "지출 계획" },
          { id: "calendar", label: "납부 캘린더" },
          { id: "income", label: "수입·상여" },
          { id: "cards", label: "카드" },
          { id: "flow", label: "월별 흐름" },
        ]}
      />

      {tab !== "flow" && (
        <OwnerFilterBar
          people={people}
          value={ownerFilter}
          onChange={setOwnerFilter}
          currentMemberId={member?.member_id}
        />
      )}

      {tab === "plans" && (
        <ExpensePlansTab ownerFilter={ownerFilter} focusId={searchParams.get("focus")} />
      )}
      {tab === "calendar" && <PaymentCalendarTab month={month} ownerFilter={ownerFilter} />}
      {tab === "income" && <IncomeAndBonusTab month={month} ownerFilter={ownerFilter} />}
      {tab === "cards" && (
        <CardsTab ownerFilter={ownerFilter} focusId={searchParams.get("focus")} />
      )}
      {tab === "flow" && <MonthlyFlowTab month={month} />}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 1. Expense Plans Tab                                                       */
/* -------------------------------------------------------------------------- */

function ExpensePlansTab({
  ownerFilter,
  focusId,
}: {
  ownerFilter: OwnerFilterValue;
  focusId: string | null;
}) {
  const qc = useQueryClient();
  const { data: people } = useHouseholdPeople();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<components["schemas"]["PlanResponse"] | null>(
    null,
  );

  const plansQuery = useQuery({
    queryKey: ["expense-plans"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/expense-plans", {
          params: { query: { status: "active", limit: 200 } },
        }),
      ),
  });

  if (plansQuery.isLoading) return <PageSkeleton />;
  if (plansQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(plansQuery.error)}
        onRetry={() => void plansQuery.refetch()}
      />
    );
  }

  const today = todaySeoul();
  const normalized = (plansQuery.data?.items ?? [])
    .filter((plan) => !plan.ended_on || plan.ended_on > today)
    .flatMap((plan) => {
      const latest = plan.versions[plan.versions.length - 1];
      return latest ? [{ plan, latest }] : [];
    })
    .filter(({ latest }) =>
      ownerMatches(
        ownerFilter,
        latest.subject_member_id,
        latest.subject_member_id ? "individual" : "joint",
      ),
    )
    .filter(({ latest }) =>
      search.trim()
        ? latest.title.toLowerCase().includes(search.trim().toLowerCase()) ||
          latest.category.toLowerCase().includes(search.trim().toLowerCase())
        : true,
    );

  const totalKrw = addKrw(
    normalized
      .filter((n) => n.latest.budget_treatment === "included")
      .map((n) => n.latest.monthly_equivalent_krw ?? n.latest.expected_amount_krw),
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="search"
            aria-label="지출 계획 검색"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="항목 이름이나 분류 검색..."
            className="sb-input pl-10"
          />
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="sb-btn-primary !min-h-11 shrink-0 text-xs"
        >
          <Plus className="h-4 w-4" />
          지출 계획 추가
        </button>
      </div>

      <div className="sb-card p-4 flex items-center justify-between">
        <span className="text-xs font-semibold text-[var(--text-muted)]">
          표시 중인 지출 계획 ({normalized.length}건)
        </span>
        <strong className="text-lg font-extrabold text-[var(--text)] tabular-nums">
          {formatKrw(totalKrw)}
        </strong>
      </div>

      {normalized.length === 0 ? (
        <EmptyState
          icon={<CalendarCheck2 className="h-6 w-6" />}
          title="등록된 지출 계획이 없어요"
          description="관리비, 통신비, 보험료, 구독료, 저축 계획을 등록하면 매달 자동으로 납부 캘린더가 만들어져요."
        />
      ) : (
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {normalized.map(({ plan, latest }) => (
            <div
              key={plan.id}
              className={`flex items-center justify-between gap-3 px-4 py-3.5 ${
                focusId === plan.id
                  ? "bg-[var(--accent-soft)]/50 ring-2 ring-inset ring-[var(--accent)]"
                  : ""
              }`}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-bold text-[var(--text)]">
                    {latest.title}
                  </span>
                  <Badge tone="neutral">{latest.category}</Badge>
                  <Badge tone="accent">
                    {ECONOMIC_KO[latest.economic_type] ?? latest.economic_type}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {FREQUENCY_KO[latest.frequency] ?? latest.frequency}
                  {latest.due_day ? ` · 매월 ${latest.due_day}일` : ""} ·{" "}
                  {personLabel(
                    people,
                    latest.subject_member_id,
                    latest.subject_member_id ? "individual" : "joint",
                  )}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-base font-extrabold text-[var(--text)] tabular-nums">
                  {formatKrw(latest.expected_amount_krw)}
                </span>
                <button
                  type="button"
                  onClick={() => setEditingPlan(plan)}
                  aria-label={`${latest.title} 수정`}
                  className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                >
                  <Pencil className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <CreateExpensePlanSheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void invalidateFinancial(qc, [["expense-plans"], ["expense-calendar"]]);
        }}
      />

      <EditExpensePlanSheet
        plan={editingPlan}
        onClose={() => setEditingPlan(null)}
        onSaved={() => {
          setEditingPlan(null);
          void invalidateFinancial(qc, [["expense-plans"], ["expense-calendar"]]);
        }}
      />
    </div>
  );
}

function CreateExpensePlanSheet({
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

  const mutation = useMutation({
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
              onChange={(e) =>
                setFrequency(e.target.value as components["schemas"]["PlanCreate"]["frequency"])
              }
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

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "계획 추가"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditExpensePlanSheet({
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
  const latest = plan ? plan.versions[plan.versions.length - 1] : null;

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
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!latest) return;
    setTitle(latest.title);
    setCategory(latest.category);
    setAmount(latest.expected_amount_krw ?? "");
    setEconomicType(latest.economic_type);
    setFrequency(latest.frequency);
    setIntervalCount(String(latest.interval_count ?? 1));
    setAnnualMonth(String(latest.annual_month ?? Number(todaySeoul().slice(5, 7))));
    setDueDay(latest.due_day ? String(latest.due_day) : "");
    setSubjectId(latest.subject_member_id ?? "");
    setConfirmDelete(false);
  }, [latest]);

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!plan || !latest) throw new Error("missing plan");
      const cleanAmt = sanitizeKrwInput(amount);
      const parsedDay = Number(dueDay);
      const parsedInterval = Math.max(1, Number(intervalCount) || 1);
      const parsedAnnualMonth = Math.min(12, Math.max(1, Number(annualMonth) || 1));
      const today = todaySeoul();
      const effectiveFrom =
        latest.tracking_mode === "scheduled" && latest.effective_from >= today
          ? addDaysIso(latest.effective_from, 1)
          : today;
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
            amount_mode: cleanAmt ? "fixed" : "variable",
            expected_amount_krw: cleanAmt || null,
            economic_type: economicType,
            frequency,
            interval_count: parsedInterval,
            plan_kind: frequency === "monthly" ? latest.plan_kind : "recurring",
            budget_treatment: latest.budget_treatment,
            tracking_mode: latest.tracking_mode,
            anchor_date: frequency === "days" ? (latest.anchor_date ?? effectiveFrom) : null,
            annual_month: frequency === "annual" ? parsedAnnualMonth : null,
            account_id: latest.account_id ?? null,
            card_id: latest.card_id ?? null,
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

  const deleteMutation = useMutation({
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
              onChange={(e) =>
                setFrequency(e.target.value as components["schemas"]["PlanChange"]["frequency"])
              }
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

        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmDelete ? (
            <button
              type="button"
              disabled={deleteMutation.isPending}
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
            <button type="submit" disabled={saveMutation.isPending} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Auto Monthly Payment Calendar Tab (1-Tap Paid Check)                    */
/* -------------------------------------------------------------------------- */

function PaymentCalendarTab({
  month,
  ownerFilter,
}: {
  month: string;
  ownerFilter: OwnerFilterValue;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();

  const query = useQuery({
    queryKey: ["expense-calendar", month],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/expense-plans/calendar", {
          params: { query: { month } },
        }),
      ),
  });

  const toggleMutation = useMutation({
    mutationFn: async (item: components["schemas"]["PlanCalendarItem"]) => {
      if (item.checked) {
        return apiCall(() =>
          apiClient.DELETE("/api/v1/expense-plans/{plan_id}/paid-check", {
            params: { path: { plan_id: item.rule_id }, query: { month } },
          }),
        );
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/expense-plans/{plan_id}/paid-check", {
          params: { path: { plan_id: item.rule_id } },
          body: { month, paid_on: todaySeoul() },
        }),
      );
    },
    onSuccess: (_res, item) => {
      void qc.invalidateQueries({ queryKey: ["expense-calendar", month] });
      void qc.invalidateQueries({ queryKey: ["activity"] });
      toast(item.checked ? `${item.title} 납부 체크를 해제했어요.` : `${item.title} 납부 완료!`);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  }
  const cal = query.data;
  if (!cal) return null;

  const items = cal.items.filter((it) =>
    ownerMatches(ownerFilter, it.subject_member_id, it.subject_member_id ? "individual" : "joint"),
  );
  const filteredTotalCount = items.length;
  const filteredCheckedCount = items.filter((it) => it.checked).length;
  const filteredTotalDue = addKrw(
    items.filter((it) => it.budget_treatment === "included").map((it) => it.expected_amount_krw),
  );
  const filteredPaid = addKrw(
    items
      .filter((it) => it.budget_treatment === "included" && it.checked)
      .map((it) => it.expected_amount_krw),
  );
  const filteredRemainingBig = parseKrwBigInt(filteredTotalDue) - parseKrwBigInt(filteredPaid);
  const filteredRemaining = (filteredRemainingBig > 0n ? filteredRemainingBig : 0n).toString();
  const displayChecked = ownerFilter === "all" ? cal.checked_count : filteredCheckedCount;
  const displayTotal = ownerFilter === "all" ? cal.total_count : filteredTotalCount;
  const displayPaid = ownerFilter === "all" ? cal.paid_krw : filteredPaid;
  const displayRemaining = ownerFilter === "all" ? cal.remaining_krw : filteredRemaining;
  const pct = displayTotal > 0 ? Math.round((displayChecked / displayTotal) * 100) : 0;

  return (
    <div className="space-y-4">
      <div className="sb-card p-5 space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-[var(--text-muted)]">
              {formatMonthKo(cal.month)} 납부 진행률
            </p>
            <p className="mt-0.5 text-xl font-extrabold text-[var(--text)] tabular-nums">
              {displayChecked} / {displayTotal}건 완료 ({pct}%)
            </p>
          </div>
          <div className="text-right text-xs tabular-nums">
            <p className="text-[var(--positive)] font-semibold">완료 {formatKrw(displayPaid)}</p>
            <p className="text-[var(--text-muted)]">남음 {formatKrw(displayRemaining)}</p>
          </div>
        </div>
        <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
          <div
            className="h-full rounded-full bg-[var(--accent)] transition-all"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<CalendarCheck2 className="h-6 w-6" />}
          title="이번 달 납부 예정 항목이 없어요"
          description="지출 계획 탭에서 매월 나가는 항목과 납부일을 등록해 보세요."
        />
      ) : (
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {items.map((item) => (
            <button
              key={item.rule_id}
              type="button"
              aria-pressed={item.checked}
              disabled={toggleMutation.isPending}
              onClick={() => toggleMutation.mutate(item)}
              className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[var(--surface-subtle)]/60"
            >
              <div className="flex min-w-0 items-center gap-3">
                {item.checked ? (
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-[var(--accent)]" />
                ) : (
                  <Circle className="h-5 w-5 shrink-0 text-[var(--border-strong)]" />
                )}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`truncate text-sm font-bold ${
                        item.checked
                          ? "text-[var(--text-muted)] line-through"
                          : "text-[var(--text)]"
                      }`}
                    >
                      {item.title}
                    </span>
                    <Badge tone="neutral">매월 {item.due_day}일</Badge>
                    <Badge tone="neutral">
                      {personLabel(
                        people,
                        item.subject_member_id,
                        item.subject_member_id ? "individual" : "joint",
                      )}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                    {item.category}
                    {item.paid_on ? ` · ${formatDateKo(item.paid_on)} 완료` : ""}
                  </p>
                </div>
              </div>
              <span
                className={`shrink-0 text-sm font-extrabold tabular-nums ${
                  item.checked ? "text-[var(--text-muted)]" : "text-[var(--text)]"
                }`}
              >
                {formatKrw(item.expected_amount_krw)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Income & Bonus Tab                                                      */
/* -------------------------------------------------------------------------- */

function IncomeAndBonusTab({
  month,
  ownerFilter,
}: {
  month: string;
  ownerFilter: OwnerFilterValue;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [incomeModal, setIncomeModal] = useState<"actual" | "expected" | null>(null);
  const [editingExpected, setEditingExpected] = useState<
    components["schemas"]["ExpectedResponse"] | null
  >(null);
  const [editingActual, setEditingActual] = useState<
    components["schemas"]["IncomeListResponse"]["items"][number] | null
  >(null);
  const [bonusModal, setBonusModal] = useState<{
    mode: "create" | "edit";
    bonus?: components["schemas"]["BonusResponse"];
  } | null>(null);

  const expectedQuery = useQuery({
    queryKey: ["income", "expected"],
    queryFn: () => apiCall(() => apiClient.GET("/api/v1/income-planning/expected")),
  });

  const actualQuery = useQuery({
    queryKey: ["income", "actual", month],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/income", {
          params: { query: { month, limit: 100 } },
        }),
      ),
  });

  const bonusQuery = useQuery({
    queryKey: ["income", "bonuses"],
    queryFn: () => apiCall(() => apiClient.GET("/api/v1/income-planning/bonuses")),
  });

  if (expectedQuery.isLoading || actualQuery.isLoading) return <PageSkeleton />;
  if (expectedQuery.isError || actualQuery.isError || bonusQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(expectedQuery.error ?? actualQuery.error ?? bonusQuery.error)}
        onRetry={() => {
          void expectedQuery.refetch();
          void actualQuery.refetch();
          void bonusQuery.refetch();
        }}
      />
    );
  }

  const expectedItems = (expectedQuery.data?.items ?? []).filter(
    (e) => e.active && ownerMatches(ownerFilter, e.member_id, "individual"),
  );
  const actualItems = (actualQuery.data?.items ?? []).filter(
    (a) => a.state === "active" && ownerMatches(ownerFilter, a.member_id, "individual"),
  );
  const bonusItems = (bonusQuery.data?.items ?? []).filter(
    (b) => b.active && ownerMatches(ownerFilter, b.member_id, "individual"),
  );

  const totalExpected = addKrw(expectedItems.map((e) => e.amount_krw));
  const totalActual = actualItems
    .reduce(
      (sum, a) =>
        sum + (a.flow === "out" ? -parseKrwBigInt(a.amount_krw) : parseKrwBigInt(a.amount_krw)),
      0n,
    )
    .toString();

  const invalidateIncome = () => {
    void invalidateFinancial(qc, [["income"]]);
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sb-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-muted)]">
              월 예상 수입 합계
            </span>
            <button
              type="button"
              onClick={() => setIncomeModal("expected")}
              className="sb-btn-ghost !min-h-7 !px-2 text-xs text-[var(--accent-text)]"
            >
              <Plus className="h-3.5 w-3.5" /> 추가
            </button>
          </div>
          <p className="mt-1 text-2xl font-extrabold text-[var(--text)] tabular-nums">
            {formatKrw(totalExpected)}
          </p>
        </div>

        <div className="sb-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-muted)]">
              {formatMonthKo(month)} 실제 수입
            </span>
            <button
              type="button"
              onClick={() => setIncomeModal("actual")}
              className="sb-btn-primary !min-h-8 !px-3 text-xs"
            >
              <Plus className="h-3.5 w-3.5" /> 수입 기록
            </button>
          </div>
          <p className="mt-1 text-2xl font-extrabold text-[var(--accent-text)] tabular-nums">
            {formatKrw(totalActual)}
          </p>
        </div>
      </div>

      {/* Expected Income List */}
      <section className="space-y-2">
        <h2 className="px-1 text-sm font-bold text-[var(--text-secondary)]">
          월 예상 수입 ({expectedItems.length})
        </h2>
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {expectedItems.length === 0 ? (
            <p className="p-5 text-center text-xs text-[var(--text-muted)]">
              예상 월급이나 정기 수입을 등록해 두면 홈에서 월간 여유를 바로 계산해 드려요.
            </p>
          ) : (
            expectedItems.map((it) => (
              <div key={it.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-[var(--text)]">{it.label}</p>
                  <p className="text-xs text-[var(--text-muted)]">
                    {personLabel(people, it.member_id, "individual")}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm font-bold text-[var(--text)] tabular-nums">
                    {formatKrw(it.amount_krw)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditingExpected(it)}
                    aria-label={`${it.label} 수정`}
                    className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Actual Income List */}
      <section className="space-y-2">
        <h2 className="px-1 text-sm font-bold text-[var(--text-secondary)]">
          {formatMonthKo(month)} 실제 수입 내역 ({actualItems.length})
        </h2>
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {actualItems.length === 0 ? (
            <p className="p-5 text-center text-xs text-[var(--text-muted)]">
              이번 달 기록된 실제 수입이 없어요.
            </p>
          ) : (
            actualItems.map((rec) => {
              const isOut = rec.flow === "out";
              return (
                <div key={rec.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-[var(--text)]">
                        {rec.note || INCOME_KIND_KO[rec.kind] || rec.kind}
                      </span>
                      <Badge tone="neutral">
                        {personLabel(people, rec.member_id, "individual")}
                      </Badge>
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">
                      {INCOME_KIND_KO[rec.kind] ?? rec.kind} ·{" "}
                      {rec.occurred_on ? formatDateKo(rec.occurred_on) : rec.period_month}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      className={`text-sm font-bold tabular-nums ${
                        isOut ? "text-[var(--danger)]" : "text-[var(--positive)]"
                      }`}
                    >
                      {isOut ? "-" : "+"}
                      {formatKrw(rec.amount_krw)}
                    </span>
                    {rec.editable && (
                      <button
                        type="button"
                        onClick={() => setEditingActual(rec)}
                        aria-label="수입 기록 수정"
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Bonus Records */}
      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-sm font-bold text-[var(--text-secondary)]">
            상여·성과급 ({bonusItems.length})
          </h2>
          <button
            type="button"
            onClick={() => setBonusModal({ mode: "create" })}
            className="sb-btn-ghost !min-h-7 !px-2 text-xs text-[var(--accent-text)]"
          >
            <Plus className="h-3.5 w-3.5" /> 상여 추가
          </button>
        </div>
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {bonusItems.length === 0 ? (
            <p className="p-5 text-center text-xs text-[var(--text-muted)]">
              TAI·OPI 등 상여·성과급 예정이나 수령 내역을 기록해 둘 수 있어요.
            </p>
          ) : (
            bonusItems.map((b) => (
              <div key={b.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-[var(--text)]">
                      {b.performance_year}년 {b.award_kind.toUpperCase()}
                    </span>
                    <Badge tone={b.received ? "positive" : "warning"}>
                      {b.received ? "수령 완료" : "예정"}
                    </Badge>
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">
                    {personLabel(people, b.member_id, "individual")}
                    {b.payment_month ? ` · ${b.payment_month}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm font-bold text-[var(--text)] tabular-nums">
                    {formatKrw(b.net_cash_krw ?? b.gross_krw)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setBonusModal({ mode: "edit", bonus: b })}
                    aria-label="상여 수정"
                    className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Quick Income / Expected Sheet */}
      <QuickIncomeSheet
        mode={incomeModal}
        month={month}
        defaultMemberId={member?.member_id ?? ""}
        onClose={() => setIncomeModal(null)}
        onSaved={() => {
          setIncomeModal(null);
          toast("수입 정보를 저장했어요.");
          invalidateIncome();
        }}
      />

      <EditExpectedIncomeSheet
        item={editingExpected}
        onClose={() => setEditingExpected(null)}
        onSaved={() => {
          setEditingExpected(null);
          invalidateIncome();
        }}
      />

      <EditActualIncomeSheet
        item={editingActual}
        onClose={() => setEditingActual(null)}
        onSaved={() => {
          setEditingActual(null);
          invalidateIncome();
        }}
      />

      <BonusSheet
        target={bonusModal}
        defaultMemberId={member?.member_id ?? ""}
        onClose={() => setBonusModal(null)}
        onSaved={() => {
          setBonusModal(null);
          invalidateIncome();
        }}
      />
    </div>
  );
}

function QuickIncomeSheet({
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

  const mutation = useMutation<unknown, unknown, boolean>({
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
      setDuplicateWarning(false);
      onSaved();
    },
    onError: (err) => {
      const apiErr = toApiError(err);
      if (apiErr.code === "INCOME_DUPLICATE_SUSPECTED") {
        setDuplicateWarning(true);
        toast({
          message:
            "같은 날·비슷한 금액의 수입이 이미 있어요. 중복 저장하려면 한 번 더 눌러 주세요.",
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
        className="space-y-4"
      >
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
          <label htmlFor="inc-label" className="text-xs font-semibold text-[var(--text-secondary)]">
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
            onChange={(e) => {
              setAmount(sanitizeKrwInput(e.target.value));
              setDuplicateWarning(false);
            }}
            placeholder="4,500,000"
            className="sb-input text-right tabular-nums"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : duplicateWarning ? "중복 확인 · 저장" : "저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditExpectedIncomeSheet({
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
    setAmount(item.amount_krw ?? "");
    setMemberId(item.member_id ?? "");
    setConfirmRemove(false);
  }, [item]);

  const updateMutation = useMutation({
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

        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmRemove ? (
            <button
              type="button"
              disabled={updateMutation.isPending}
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
            <button type="submit" disabled={updateMutation.isPending} className="sb-btn-primary">
              {updateMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditActualIncomeSheet({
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

  const saveMutation = useMutation({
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

  const voidMutation = useMutation({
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
              disabled={voidMutation.isPending}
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
            <button type="submit" disabled={saveMutation.isPending} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

function BonusSheet({
  target,
  defaultMemberId,
  onClose,
  onSaved,
}: {
  target: {
    mode: "create" | "edit";
    bonus?: components["schemas"]["BonusResponse"];
  } | null;
  defaultMemberId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const bonus = target?.bonus ?? null;

  const memberPeople = useMemo(
    () => (people ?? []).filter((p) => p.active && p.member_id),
    [people],
  );

  const seoulYear = Number(currentMonthSeoul().slice(0, 4)) || 2026;
  const [memberId, setMemberId] = useState(defaultMemberId);
  const [year, setYear] = useState(String(seoulYear));
  const [awardKind, setAwardKind] =
    useState<components["schemas"]["BonusInput"]["award_kind"]>("opi");
  const [paymentMonth, setPaymentMonth] = useState("");
  const [netCash, setNetCash] = useState("");
  const [gross, setGross] = useState("");
  const [received, setReceived] = useState(false);
  const [note, setNote] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    if (!target) return;
    if (bonus) {
      setMemberId(bonus.member_id);
      setYear(String(bonus.performance_year));
      setAwardKind(bonus.award_kind);
      setPaymentMonth(bonus.payment_month ?? "");
      setNetCash(bonus.net_cash_krw ?? "");
      setGross(bonus.gross_krw ?? "");
      setReceived(bonus.received);
      setNote(bonus.note ?? "");
    } else {
      setMemberId(defaultMemberId || memberPeople[0]?.member_id || "");
      setYear(String(seoulYear));
      setAwardKind("opi");
      setPaymentMonth("");
      setNetCash("");
      setGross("");
      setReceived(false);
      setNote("");
    }
    setConfirmRemove(false);
  }, [target, bonus, defaultMemberId, memberPeople, seoulYear]);

  const resolvedMemberId = memberId || memberPeople[0]?.member_id || defaultMemberId;

  const mutation = useMutation<unknown, unknown, boolean>({
    mutationFn: (active: boolean) => {
      const cleanNet = sanitizeKrwInput(netCash);
      const cleanGross = sanitizeKrwInput(gross);
      if (active && received && (!paymentMonth.trim() || !cleanNet)) {
        throw new ApiError(
          422,
          "VALIDATION_ERROR",
          "수령 완료로 기록할 때는 지급월과 실수령액을 모두 입력해 주세요.",
        );
      }
      if (bonus) {
        return apiCall(() =>
          apiClient.PUT("/api/v1/income-planning/bonuses/{record_id}", {
            params: {
              path: { record_id: bonus.id },
              header: {
                "If-Match": `"${bonus.version}"`,
                "Idempotency-Key": newIdempotencyKey(),
              },
            },
            body: {
              member_id: resolvedMemberId,
              performance_year: Number(year) || bonus.performance_year,
              award_kind: awardKind,
              payment_month: paymentMonth.trim() || null,
              net_cash_krw: cleanNet || null,
              gross_krw: cleanGross || null,
              received,
              active,
              note: note.trim() || null,
              reason: active ? "상여 정보 수정" : "상여 기록 삭제",
            },
          }),
        );
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/income-planning/bonuses", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            member_id: resolvedMemberId,
            performance_year: Number(year) || seoulYear,
            award_kind: awardKind,
            payment_month: paymentMonth.trim() || null,
            net_cash_krw: cleanNet || null,
            gross_krw: cleanGross || null,
            received,
            active: true,
            note: note.trim() || null,
          },
        }),
      );
    },
    onSuccess: (_res, active) => {
      toast(
        !active
          ? "상여 기록을 삭제했어요."
          : bonus
            ? "상여 정보를 수정했어요."
            : "상여·성과급을 등록했어요.",
      );
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={Boolean(target)}
      onClose={onClose}
      title={bonus ? "상여·성과급 수정" : "상여·성과급 추가"}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate(true);
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="bn-who" className="text-xs font-semibold text-[var(--text-secondary)]">
              구성원
            </label>
            <select
              id="bn-who"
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
          <div className="space-y-1">
            <label htmlFor="bn-kind" className="text-xs font-semibold text-[var(--text-secondary)]">
              구분
            </label>
            <select
              id="bn-kind"
              value={awardKind}
              onChange={(e) =>
                setAwardKind(e.target.value as components["schemas"]["BonusInput"]["award_kind"])
              }
              className="sb-input"
            >
              <option value="opi">OPI (성과급)</option>
              <option value="tai_h1">TAI 상반기</option>
              <option value="tai_h2">TAI 하반기</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="bn-year" className="text-xs font-semibold text-[var(--text-secondary)]">
              성과 연도 *
            </label>
            <input
              id="bn-year"
              type="number"
              required
              min={2020}
              max={2099}
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="bn-pm" className="text-xs font-semibold text-[var(--text-secondary)]">
              지급월 {received ? "*" : "(선택)"}
            </label>
            <input
              id="bn-pm"
              type="month"
              required={received}
              value={paymentMonth}
              onChange={(e) => setPaymentMonth(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="bn-net" className="text-xs font-semibold text-[var(--text-secondary)]">
              실수령액 (원) {received ? "*" : ""}
            </label>
            <input
              id="bn-net"
              inputMode="numeric"
              required={received}
              value={formatKrwInputDisplay(netCash)}
              onChange={(e) => setNetCash(sanitizeKrwInput(e.target.value))}
              placeholder="3,000,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="bn-gross"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              세전 금액 (선택)
            </label>
            <input
              id="bn-gross"
              inputMode="numeric"
              value={formatKrwInputDisplay(gross)}
              onChange={(e) => setGross(sanitizeKrwInput(e.target.value))}
              placeholder="4,000,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="bn-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="bn-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </div>

        <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={received}
            onChange={(e) => setReceived(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span>수령 완료</span>
        </label>

        <div className="flex items-center justify-between gap-2 pt-2">
          {bonus ? (
            confirmRemove ? (
              <button
                type="button"
                disabled={mutation.isPending}
                onClick={() => mutation.mutate(false)}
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
            )
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
              {mutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Cards Tab (Passwordless Server-Encrypted Card Details Reveal & Edit)    */
/* -------------------------------------------------------------------------- */

function CardsTab({
  ownerFilter,
  focusId,
}: {
  ownerFilter: OwnerFilterValue;
  focusId: string | null;
}) {
  const qc = useQueryClient();
  const { data: people } = useHouseholdPeople();
  const [createOpen, setCreateOpen] = useState(false);
  const [activeCardId, setActiveCardId] = useState<string | null>(null);

  const cardsQuery = useQuery({
    queryKey: ["cards"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/cards", {
          params: { query: { status: "active", limit: 100 } },
        }),
      ),
  });

  if (cardsQuery.isLoading) return <PageSkeleton />;
  if (cardsQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(cardsQuery.error)}
        onRetry={() => void cardsQuery.refetch()}
      />
    );
  }

  const allCards = cardsQuery.data?.items ?? [];
  const cards = allCards.filter((c) => ownerMatches(ownerFilter, c.owner_member_id, "individual"));
  const activeCard = allCards.find((c) => c.id === activeCardId) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-[var(--text-muted)]">
          카드를 누르면 카드번호(4자리 구분)·유효기간·CVC 확인, 정보 수정까지 바로 할 수 있어요.
        </p>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="sb-btn-primary !min-h-10 shrink-0 text-xs"
        >
          <Plus className="h-4 w-4" />
          카드 추가
        </button>
      </div>

      {cards.length === 0 ? (
        <EmptyState
          icon={<CreditCard className="h-6 w-6" />}
          title="등록된 카드가 없어요"
          description="부부가 함께 쓰는 신용·체크카드를 등록해 두면 결제일과 카드번호를 바로 찾을 수 있어요."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {cards.map((card) => (
            <button
              key={card.id}
              type="button"
              onClick={() => setActiveCardId(card.id)}
              className={`sb-card p-4 text-left transition-all hover:border-[var(--accent)]/60 ${
                focusId === card.id ? "ring-2 ring-[var(--accent)] border-[var(--accent)]" : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Badge tone="accent">{CARD_TYPE_KO[card.card_type] ?? card.card_type}</Badge>
                  <Badge tone="neutral">
                    {personLabel(people, card.owner_member_id, "individual")}
                  </Badge>
                </div>
                {card.has_stored_details && <Badge tone="positive">상세 저장됨</Badge>}
              </div>
              <h3 className="mt-2.5 text-base font-bold text-[var(--text)]">
                {card.alias || card.product_name}
              </h3>
              <p className="mt-0.5 font-mono text-xs tracking-wider text-[var(--text-muted)] tabular-nums">
                {card.issuer_name} · {formatMaskedCardPan(card.masked_number, card.last_four)}
              </p>
              <div className="mt-3 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>
                  {card.settlement_day ? `결제일 매월 ${card.settlement_day}일` : "결제일 미지정"}
                </span>
                {card.annual_fee_krw && (
                  <span className="tabular-nums">연회비 {formatKrw(card.annual_fee_krw)}</span>
                )}
              </div>
            </button>
          ))}
        </div>
      )}

      <CreateCardSheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void invalidateFinancial(qc, [["cards"]]);
        }}
      />

      <CardDetailSheet
        card={activeCard}
        onClose={() => setActiveCardId(null)}
        onUpdated={async () => {
          await invalidateFinancial(qc, [["cards"]]);
        }}
        onRemoved={() => {
          setActiveCardId(null);
          void invalidateFinancial(qc, [["cards"]]);
        }}
      />
    </div>
  );
}

function CreateCardSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [issuer, setIssuer] = useState("");
  const [productName, setProductName] = useState("");
  const [alias, setAlias] = useState("");
  const [cardType, setCardType] = useState<"credit" | "debit">("credit");
  const [ownerId, setOwnerId] = useState(member?.member_id ?? "");
  const [settlementDay, setSettlementDay] = useState("14");
  const [annualFee, setAnnualFee] = useState("");
  const [pan, setPan] = useState("");
  const [expiryMonth, setExpiryMonth] = useState("");
  const [expiryYear, setExpiryYear] = useState("");
  const [cvc, setCvc] = useState("");
  const [createdCard, setCreatedCard] = useState<{ id: string; version: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setCreatedCard(null);
      setPan("");
      setExpiryMonth("");
      setExpiryYear("");
      setCvc("");
    }
  }, [open]);

  const resolvedOwner = ownerId || people?.find((p) => p.active)?.id || member?.member_id || "";

  const mutation = useMutation({
    mutationFn: async () => {
      const cleanPan = pan.replace(/\D/g, "");
      const hasDetails = cleanPan.length > 0;
      const expMonthNum = Number(expiryMonth);
      const expYearNum = Number(expiryYear.length === 2 ? `20${expiryYear}` : expiryYear);
      const cleanCvc = cvc.replace(/\D/g, "");
      if (hasDetails) {
        if (cleanPan.length < 13 || cleanPan.length > 19) {
          throw new ApiError(422, "VALIDATION_ERROR", "카드번호는 숫자 13~19자리로 입력해 주세요.");
        }
        if (!expiryMonth || !expiryYear || expMonthNum < 1 || expMonthNum > 12) {
          throw new ApiError(
            422,
            "VALIDATION_ERROR",
            "카드번호를 입력할 때는 올바른 만료 월(1~12)과 연도를 함께 입력해 주세요.",
          );
        }
        if (expYearNum < 2020 || expYearNum > 2099) {
          throw new ApiError(422, "VALIDATION_ERROR", "유효기간 연도를 확인해 주세요.");
        }
        if (cleanCvc && (cleanCvc.length < 3 || cleanCvc.length > 4)) {
          throw new ApiError(422, "VALIDATION_ERROR", "CVC는 숫자 3~4자리로 입력해 주세요.");
        }
      }
      const targetCard =
        createdCard ??
        (await apiCall(() =>
          apiClient.POST("/api/v1/cards", {
            body: {
              owner_member_id: resolvedOwner,
              issuer_name: issuer.trim(),
              product_name: productName.trim(),
              alias: alias.trim() || null,
              card_type: cardType,
              settlement_day: Number(settlementDay) || null,
              annual_fee_krw: sanitizeKrwInput(annualFee) || null,
            },
          }),
        ));
      if (!createdCard) {
        setCreatedCard({ id: targetCard.id, version: targetCard.version });
      }
      if (hasDetails) {
        await apiCall(() =>
          apiClient.PUT("/api/v1/cards/{card_id}/stored-details", {
            params: {
              path: { card_id: targetCard.id },
              header: { "If-Match": `"${targetCard.version}"` },
            },
            body: {
              pan: cleanPan,
              expiry_month: expMonthNum,
              expiry_year: expYearNum,
              cvc: cleanCvc || null,
            },
          }),
        );
      }
      return targetCard;
    },
    onSuccess: () => {
      setCreatedCard(null);
      setIssuer("");
      setProductName("");
      setAlias("");
      setAnnualFee("");
      setPan("");
      setExpiryMonth("");
      setExpiryYear("");
      setCvc("");
      toast("카드를 등록했어요.");
      onCreated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet open={open} onClose={onClose} title="새 카드 추가">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="c-issuer"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              카드사 *
            </label>
            <input
              id="c-issuer"
              required
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
              placeholder="예: 현대카드, 신한카드"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="c-type" className="text-xs font-semibold text-[var(--text-secondary)]">
              종류
            </label>
            <select
              id="c-type"
              value={cardType}
              onChange={(e) => setCardType(e.target.value as "credit" | "debit")}
              className="sb-input"
            >
              <option value="credit">신용카드</option>
              <option value="debit">체크카드</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="c-name" className="text-xs font-semibold text-[var(--text-secondary)]">
              카드 이름 *
            </label>
            <input
              id="c-name"
              required
              value={productName}
              onChange={(e) => setProductName(e.target.value)}
              placeholder="예: ZERO Edition3"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="c-alias" className="text-xs font-semibold text-[var(--text-secondary)]">
              별칭 (선택)
            </label>
            <input
              id="c-alias"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder="예: 생활비 카드"
              className="sb-input"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="c-owner" className="text-xs font-semibold text-[var(--text-secondary)]">
            명의자
          </label>
          <OwnerSelect
            id="c-owner"
            people={people}
            value={resolvedOwner}
            onChange={setOwnerId}
            allowJoint={false}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="c-day" className="text-xs font-semibold text-[var(--text-secondary)]">
              결제일 (선택)
            </label>
            <input
              id="c-day"
              type="number"
              min={1}
              max={31}
              value={settlementDay}
              onChange={(e) => setSettlementDay(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="c-fee" className="text-xs font-semibold text-[var(--text-secondary)]">
              연회비 (원)
            </label>
            <input
              id="c-fee"
              inputMode="numeric"
              value={formatKrwInputDisplay(annualFee)}
              onChange={(e) => setAnnualFee(sanitizeKrwInput(e.target.value))}
              placeholder="15,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        {/* Optional Card Number / Expiry / CVC right at creation */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3.5 space-y-3">
          <p className="text-xs font-semibold text-[var(--text-secondary)]">
            카드번호·유효기간·CVC (선택 · 서버 암호화 저장)
          </p>
          <input
            id="c-pan"
            aria-label="카드번호"
            inputMode="numeric"
            value={pan}
            onChange={(e) => setPan(formatCardPan(e.target.value))}
            placeholder="4000 0000 0000 0002 (4자리 자동 띄어쓰기)"
            className="sb-input font-mono tracking-wider tabular-nums"
          />
          <div className="grid grid-cols-3 gap-2">
            <input
              aria-label="유효기간 월"
              inputMode="numeric"
              maxLength={2}
              value={expiryMonth}
              onChange={(e) => setExpiryMonth(e.target.value.replace(/\D/g, ""))}
              placeholder="월 (MM)"
              className="sb-input text-center tabular-nums"
            />
            <input
              aria-label="유효기간 연도"
              inputMode="numeric"
              maxLength={4}
              value={expiryYear}
              onChange={(e) => setExpiryYear(e.target.value.replace(/\D/g, ""))}
              placeholder="연도 (YYYY)"
              className="sb-input text-center tabular-nums"
            />
            <input
              aria-label="CVC 보안코드"
              inputMode="numeric"
              maxLength={4}
              value={cvc}
              onChange={(e) => setCvc(e.target.value.replace(/\D/g, ""))}
              placeholder="CVC"
              className="sb-input text-center tabular-nums"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "카드 저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function CardDetailSheet({
  card,
  onClose,
  onUpdated,
  onRemoved,
}: {
  card: components["schemas"]["CardResponse"] | null;
  onClose: () => void;
  onUpdated: () => Promise<void> | void;
  onRemoved: () => void;
}) {
  const { toast } = useToast();
  const { appLock } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [revealed, setRevealed] = useState<
    components["schemas"]["CardStoredDetailsResponse"] | null
  >(null);
  const [mode, setMode] = useState<"view" | "edit-secret" | "edit-meta">("view");
  const [pan, setPan] = useState("");
  const [expiryMonth, setExpiryMonth] = useState("");
  const [expiryYear, setExpiryYear] = useState("");
  const [cvc, setCvc] = useState("");
  const [loadingReveal, setLoadingReveal] = useState(false);

  // Auto-mask revealed card details after 30s and clear secrets on lock/background.
  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(() => setRevealed(null), 30_000);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  useEffect(() => {
    if (appLock?.locked) {
      setRevealed(null);
      setPan("");
      setExpiryMonth("");
      setExpiryYear("");
      setCvc("");
    }
  }, [appLock?.locked]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        setRevealed(null);
        setPan("");
        setExpiryMonth("");
        setExpiryYear("");
        setCvc("");
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Meta fields
  const [issuer, setIssuer] = useState("");
  const [productName, setProductName] = useState("");
  const [alias, setAlias] = useState("");
  const [cardType, setCardType] = useState<"credit" | "debit">("credit");
  const [ownerId, setOwnerId] = useState("");
  const [settlementDay, setSettlementDay] = useState("");
  const [annualFee, setAnnualFee] = useState("");
  const [confirmAction, setConfirmAction] = useState<"delete" | "archive" | null>(null);
  const [archiveLinkInfo, setArchiveLinkInfo] = useState<{
    count: number;
    usageDigest: string | null;
  } | null>(null);

  useEffect(() => {
    if (!card) return;
    setIssuer(card.issuer_name);
    setProductName(card.product_name);
    setAlias(card.alias ?? "");
    setCardType(card.card_type);
    setOwnerId(card.owner_member_id);
    setSettlementDay(card.settlement_day ? String(card.settlement_day) : "");
    setAnnualFee(card.annual_fee_krw ?? "");
    setConfirmAction(null);
    setArchiveLinkInfo(null);
  }, [card]);

  const handleClose = () => {
    setRevealed(null);
    setMode("view");
    setPan("");
    setExpiryMonth("");
    setExpiryYear("");
    setCvc("");
    setConfirmAction(null);
    setArchiveLinkInfo(null);
    onClose();
  };

  const handleReveal = async () => {
    if (!card) return;
    if (revealed) {
      setRevealed(null);
      return;
    }
    setLoadingReveal(true);
    try {
      const res = await apiCall(() =>
        apiClient.POST("/api/v1/cards/{card_id}/stored-details/reveal", {
          params: { path: { card_id: card.id } },
        }),
      );
      setRevealed(res);
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    } finally {
      setLoadingReveal(false);
    }
  };

  const saveSecretMutation = useMutation({
    mutationFn: () => {
      if (!card) throw new Error("no card");
      return apiCall(() =>
        apiClient.PUT("/api/v1/cards/{card_id}/stored-details", {
          params: {
            path: { card_id: card.id },
            header: { "If-Match": `"${card.version}"` },
          },
          body: {
            pan: pan.replace(/\D/g, ""),
            expiry_month: Number(expiryMonth),
            expiry_year: Number(expiryYear.length === 2 ? `20${expiryYear}` : expiryYear),
            cvc: cvc.replace(/\D/g, "") || null,
          },
        }),
      );
    },
    onSuccess: async () => {
      setMode("view");
      setPan("");
      setExpiryMonth("");
      setExpiryYear("");
      setCvc("");
      toast("카드 상세 정보를 안전하게 저장했어요.");
      await onUpdated();
      if (card) {
        try {
          const fresh = await apiCall(() =>
            apiClient.POST("/api/v1/cards/{card_id}/stored-details/reveal", {
              params: { path: { card_id: card.id } },
            }),
          );
          setRevealed(fresh);
        } catch {
          // ignore
        }
      }
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const saveMetaMutation = useMutation({
    mutationFn: () => {
      if (!card) throw new Error("no card");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/cards/{card_id}", {
          params: {
            path: { card_id: card.id },
            header: { "If-Match": `"${card.version}"` },
          },
          body: {
            issuer_name: issuer.trim(),
            product_name: productName.trim(),
            alias: alias.trim() || null,
            card_type: cardType,
            owner_member_id: ownerId || card.owner_member_id,
            settlement_day: Number(settlementDay) || null,
            annual_fee_krw: sanitizeKrwInput(annualFee) || null,
            closure_ack: false,
          },
        }),
      );
    },
    onSuccess: async () => {
      setMode("view");
      toast("카드 기본 정보를 수정했어요.");
      await onUpdated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useMutation({
    mutationFn: () => {
      if (!card) throw new Error("no card");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/cards/{card_id}", {
          params: {
            path: { card_id: card.id },
            header: { "If-Match": `"${card.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("카드를 삭제했어요.");
      setRevealed(null);
      setMode("view");
      onRemoved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const prepareArchive = async () => {
    if (!card) return;
    try {
      const links = await apiCall(() =>
        apiClient.GET("/api/v1/cards/{resource_id}/payment-links", {
          params: { path: { resource_id: card.id }, query: { as_of_date: todaySeoul() } },
        }),
      );
      const count = links.rules.total_count + links.obligations.total_count;
      setArchiveLinkInfo({
        count,
        usageDigest: links.requires_confirmation ? links.usage_digest : null,
      });
    } catch {
      setArchiveLinkInfo({ count: 0, usageDigest: null });
    }
    setConfirmAction("archive");
  };

  const archiveMutation = useMutation({
    mutationFn: async () => {
      if (!card) throw new Error("no card");
      const endedOn = todaySeoul();
      let closureAck = Boolean(archiveLinkInfo?.usageDigest);
      let usageDigest = archiveLinkInfo?.usageDigest ?? null;
      if (!archiveLinkInfo) {
        try {
          const links = await apiCall(() =>
            apiClient.GET("/api/v1/cards/{resource_id}/payment-links", {
              params: { path: { resource_id: card.id }, query: { as_of_date: endedOn } },
            }),
          );
          if (links.requires_confirmation) {
            closureAck = true;
            usageDigest = links.usage_digest;
          }
        } catch {
          // Proceed with default closure_ack=false if payment-links lookup is unavailable.
        }
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/cards/{card_id}/archive", {
          params: {
            path: { card_id: card.id },
            header: { "If-Match": `"${card.version}"` },
          },
          body: {
            ended_on: endedOn,
            closure_ack: closureAck,
            ...(usageDigest ? { usage_digest: usageDigest } : {}),
          },
        }),
      );
    },
    onSuccess: () => {
      toast("카드를 사용 종료(보관) 처리했어요.");
      setRevealed(null);
      setMode("view");
      onRemoved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!card) return null;

  return (
    <BottomSheet
      open={Boolean(card)}
      onClose={handleClose}
      title={card.alias || card.product_name}
      subtitle={`${card.issuer_name} · ${CARD_TYPE_KO[card.card_type] ?? card.card_type}`}
    >
      <div className="space-y-4">
        {mode === "view" && (
          <>
            <div className="rounded-2xl bg-gradient-to-br from-[#1f5d56] to-[#133b37] p-5 text-white shadow-md space-y-4">
              <div className="flex items-center justify-between text-xs text-white/80">
                <span>{card.issuer_name}</span>
                <span>{card.settlement_day ? `결제일 ${card.settlement_day}일` : ""}</span>
              </div>
              <p className="font-mono text-lg font-bold tracking-widest tabular-nums">
                {revealed
                  ? formatCardPan(revealed.pan)
                  : formatMaskedCardPan(card.masked_number, card.last_four)}
              </p>
              <div className="flex items-center justify-between text-xs text-white/90 tabular-nums">
                <span>
                  유효기간{" "}
                  {revealed
                    ? `${String(revealed.expiry_month).padStart(2, "0")}/${String(revealed.expiry_year).slice(-2)}`
                    : "••/••"}
                </span>
                <span>CVC {revealed ? (revealed.cvc ?? "—") : "•••"}</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {card.has_stored_details && (
                <button
                  type="button"
                  disabled={loadingReveal}
                  onClick={() => void handleReveal()}
                  className="sb-btn-primary flex-1 text-xs"
                >
                  {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  {loadingReveal
                    ? "불러오는 중..."
                    : revealed
                      ? "번호 숨기기"
                      : "카드번호·CVC 보기"}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (revealed) {
                    setPan(formatCardPan(revealed.pan));
                    setExpiryMonth(String(revealed.expiry_month).padStart(2, "0"));
                    setExpiryYear(String(revealed.expiry_year));
                    setCvc(revealed.cvc ?? "");
                  }
                  setMode("edit-secret");
                }}
                className="sb-btn-secondary flex-1 text-xs"
              >
                {card.has_stored_details ? "번호 수정" : "카드번호·CVC 등록"}
              </button>
              <button
                type="button"
                onClick={() => setMode("edit-meta")}
                className="sb-btn-secondary !px-3 text-xs"
              >
                <Pencil className="h-3.5 w-3.5" /> 정보 수정
              </button>
            </div>

            {revealed && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await nativeAuth.copySensitiveText(revealed.pan, "카드번호");
                    toast(ok ? "카드번호를 복사했어요." : "복사하지 못했어요.");
                  }}
                  className="sb-btn-secondary text-xs"
                >
                  <Copy className="h-3.5 w-3.5" /> 카드번호 복사
                </button>
                <button
                  type="button"
                  disabled={!revealed.cvc}
                  onClick={async () => {
                    if (!revealed.cvc) return;
                    const ok = await nativeAuth.copySensitiveText(revealed.cvc, "CVC");
                    toast(ok ? "CVC를 복사했어요." : "복사하지 못했어요.");
                  }}
                  className="sb-btn-secondary text-xs"
                >
                  <Copy className="h-3.5 w-3.5" /> CVC 복사
                </button>
              </div>
            )}
          </>
        )}

        {mode === "edit-secret" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveSecretMutation.mutate();
            }}
            className="space-y-3.5"
          >
            <div className="space-y-1">
              <label
                htmlFor="cd-pan"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                카드번호 (4자리 자동 구분 · 13~19자리 숫자) *
              </label>
              <input
                id="cd-pan"
                required
                inputMode="numeric"
                value={pan}
                onChange={(e) => setPan(formatCardPan(e.target.value))}
                placeholder="4000 0000 0000 0002"
                className="sb-input font-mono tracking-wider tabular-nums"
              />
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <label
                  htmlFor="cd-mm"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  만료 월 (MM) *
                </label>
                <input
                  id="cd-mm"
                  required
                  inputMode="numeric"
                  maxLength={2}
                  value={expiryMonth}
                  onChange={(e) => setExpiryMonth(e.target.value.replace(/\D/g, ""))}
                  placeholder="12"
                  className="sb-input text-center tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="cd-yy"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  만료 연도 (YYYY) *
                </label>
                <input
                  id="cd-yy"
                  required
                  inputMode="numeric"
                  maxLength={4}
                  value={expiryYear}
                  onChange={(e) => setExpiryYear(e.target.value.replace(/\D/g, ""))}
                  placeholder="2029"
                  className="sb-input text-center tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="cd-cvc"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  CVC (선택)
                </label>
                <input
                  id="cd-cvc"
                  inputMode="numeric"
                  maxLength={4}
                  value={cvc}
                  onChange={(e) => setCvc(e.target.value.replace(/\D/g, ""))}
                  placeholder="123"
                  className="sb-input text-center tabular-nums"
                />
              </div>
            </div>

            <p className="text-[11px] text-[var(--text-muted)]">
              입력한 카드번호와 CVC는 서버에서 AES-256-GCM으로 암호화해 안전하게 보관해요.
            </p>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setPan("");
                  setExpiryMonth("");
                  setExpiryYear("");
                  setCvc("");
                  setMode("view");
                }}
                className="sb-btn-secondary"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={saveSecretMutation.isPending}
                className="sb-btn-primary"
              >
                {saveSecretMutation.isPending ? "저장 중..." : "암호화 저장"}
              </button>
            </div>
          </form>
        )}

        {mode === "edit-meta" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveMetaMutation.mutate();
            }}
            className="space-y-4"
          >
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="ec-issuer"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  카드사 *
                </label>
                <input
                  id="ec-issuer"
                  required
                  value={issuer}
                  onChange={(e) => setIssuer(e.target.value)}
                  className="sb-input"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="ec-type"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  종류
                </label>
                <select
                  id="ec-type"
                  value={cardType}
                  onChange={(e) => setCardType(e.target.value as "credit" | "debit")}
                  className="sb-input"
                >
                  <option value="credit">신용카드</option>
                  <option value="debit">체크카드</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="ec-name"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  카드 이름 *
                </label>
                <input
                  id="ec-name"
                  required
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  className="sb-input"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="ec-alias"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  별칭 (선택)
                </label>
                <input
                  id="ec-alias"
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  className="sb-input"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="ec-owner"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                명의자
              </label>
              <OwnerSelect
                id="ec-owner"
                people={people}
                value={ownerId}
                onChange={setOwnerId}
                allowJoint={false}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="ec-day"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  결제일
                </label>
                <input
                  id="ec-day"
                  type="number"
                  min={1}
                  max={31}
                  value={settlementDay}
                  onChange={(e) => setSettlementDay(e.target.value)}
                  className="sb-input text-center tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="ec-fee"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  연회비 (원)
                </label>
                <input
                  id="ec-fee"
                  inputMode="numeric"
                  value={formatKrwInputDisplay(annualFee)}
                  onChange={(e) => setAnnualFee(sanitizeKrwInput(e.target.value))}
                  className="sb-input text-right tabular-nums"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2">
              <div className="flex items-center gap-1.5">
                {confirmAction === "delete" ? (
                  <button
                    type="button"
                    disabled={deleteMutation.isPending}
                    onClick={() => deleteMutation.mutate()}
                    className="sb-btn-danger !min-h-9 !px-3 text-xs"
                  >
                    정말 삭제
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmAction("delete")}
                    className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> 삭제
                  </button>
                )}
                {confirmAction === "archive" ? (
                  <button
                    type="button"
                    disabled={archiveMutation.isPending}
                    onClick={() => archiveMutation.mutate()}
                    className="sb-btn-secondary !min-h-9 !px-3 text-xs text-[var(--warning)]"
                  >
                    {archiveLinkInfo && archiveLinkInfo.count > 0
                      ? `연결 ${archiveLinkInfo.count}건 확인 · 종료`
                      : "사용 종료 확인"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void prepareArchive()}
                    className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--text-muted)]"
                  >
                    <Archive className="h-3.5 w-3.5" /> 사용 종료
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setMode("view")} className="sb-btn-secondary">
                  취소
                </button>
                <button
                  type="submit"
                  disabled={saveMetaMutation.isPending}
                  className="sb-btn-primary"
                >
                  {saveMetaMutation.isPending ? "저장 중..." : "저장"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </BottomSheet>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. Monthly Cashflow Trend Tab                                              */
/* -------------------------------------------------------------------------- */

function MonthlyFlowTab({ month }: { month: string }) {
  const currentMonth = currentMonthSeoul();
  const trendsTo = month > currentMonth ? currentMonth : month;
  const query = useQuery({
    queryKey: ["trends", trendsTo, 12],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/household-trends", {
          params: { query: { to: trendsTo, months: 12 } },
        }),
      ),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  }

  const planPoints = query.data?.plan ?? [];
  const chartItems = planPoints.map((p) => ({
    label: p.month,
    primaryKrw: parseKrwBigInt(p.actual_income_krw) > 0n ? p.actual_income_krw : p.income_known_krw,
    secondaryKrw: addKrw([p.spending_known_krw, p.loan_known_krw, p.transfer_known_krw]),
  }));

  return (
    <div className="space-y-4">
      <div className="sb-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Wallet className="h-4.5 w-4.5 text-[var(--accent)]" />
          <h2 className="text-base font-bold text-[var(--text)]">최근 12개월 수입·지출 흐름</h2>
        </div>
        <DualBarChart
          items={chartItems}
          primaryLabel="수입"
          secondaryLabel="지출·대출·저축"
          ariaLabel="최근 12개월 수입과 지출 비교"
        />
      </div>
    </div>
  );
}
