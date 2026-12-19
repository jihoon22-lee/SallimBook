import {
  type OwnerFilterValue,
  useHouseholdPeople,
  ownerMatches,
  personLabel,
} from "../../shared/OwnerFilterBar";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type components } from "@sallimbook/api-client";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { todaySeoul, addKrw, formatKrw } from "../../shared/format";
import { PageSkeleton, ErrorBanner, EmptyState, Badge } from "../../shared/Skeleton";
import { activeTerms } from "../../shared/household";
import { Search, Plus, CalendarCheck2, Pencil } from "lucide-react";
import { ECONOMIC_KO, FREQUENCY_KO } from "./moneyLabels";
import { CreateExpensePlanSheet, EditExpensePlanSheet } from "./ExpensePlanSheets";
import { invalidateFinancial } from "../../shared/invalidations";

export function ExpensePlansTab({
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
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/expense-plans", {
            params: { query: { cursor, limit: 200 } },
          }),
        ),
      ),
  });

  const today = todaySeoul();
  const summary = useQuery({
    queryKey: ["expense-plans", "summary", today],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/expense-plan-summary", { params: { query: { as_of: today } } }),
      ),
  });
  if (plansQuery.isLoading || summary.isLoading) return <PageSkeleton />;
  if (plansQuery.isError || summary.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(plansQuery.error ?? summary.error)}
        onRetry={() => {
          void plansQuery.refetch();
          void summary.refetch();
        }}
      />
    );
  }

  const normalized = (plansQuery.data?.items ?? [])
    .filter((plan) => !plan.ended_on || plan.ended_on > today)
    .flatMap((plan) => {
      const current = activeTerms(plan.versions, today);
      const future = plan.versions.find((v) => v.effective_from > today);
      const latest = current ?? future;
      return latest ? [{ plan, latest, pending: !current, future }] : [];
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

  const active = normalized.filter((n) => !n.pending);
  const included = active.filter((n) => n.latest.budget_treatment === "included");
  const totalKrw =
    ownerFilter === "all" && !search.trim()
      ? summary.data?.combined_known_krw
      : addKrw(included.map((n) => n.latest.monthly_equivalent_krw));
  const unknown = included.filter((n) => n.latest.expected_amount_krw == null).length;
  const unsupported = included.filter(
    (n) => n.latest.expected_amount_krw != null && n.latest.monthly_equivalent_krw == null,
  ).length;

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
          {today} 기준 월 환산 합계 ({included.length - unknown - unsupported}건)
        </span>
        <strong className="text-lg font-extrabold text-[var(--text)] tabular-nums">
          {formatKrw(totalKrw)}
        </strong>
      </div>

      <p className="px-1 text-xs text-[var(--text-muted)]">
        미정 {unknown}건 · 월 환산 불가 {unsupported}건 · 제외 {active.length - included.length}건 ·
        적용 예정 {normalized.length - active.length}건
      </p>
      {normalized.length === 0 ? (
        <EmptyState
          icon={<CalendarCheck2 className="h-6 w-6" />}
          title="등록된 지출 계획이 없어요"
          description="관리비, 통신비, 보험료, 구독료, 저축 계획을 등록하면 매달 자동으로 납부 캘린더가 만들어져요."
        />
      ) : (
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {normalized.map(({ plan, latest, pending, future }) => (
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
                  {future && (
                    <Badge tone="neutral">
                      {future.effective_from} {pending ? "적용 예정" : "변경 예정"}
                    </Badge>
                  )}
                  {latest.budget_treatment !== "included" ? (
                    <Badge tone="neutral">제외</Badge>
                  ) : latest.expected_amount_krw == null ? (
                    <Badge tone="warning">금액 미정</Badge>
                  ) : latest.monthly_equivalent_krw == null ? (
                    <Badge tone="warning">월 환산 불가</Badge>
                  ) : null}
                  <Badge tone="accent">
                    {ECONOMIC_KO[latest.economic_type] ?? latest.economic_type}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {latest.frequency === "days"
                    ? `${latest.interval_count}일마다`
                    : latest.interval_count > 1
                      ? `${latest.interval_count}${latest.frequency === "annual" ? "년" : "개월"}마다`
                      : FREQUENCY_KO[latest.frequency]}
                  {latest.annual_month ? ` ${latest.annual_month}월` : ""}
                  {latest.due_day ? ` ${latest.due_day}일` : ""} ·{" "}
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
          void invalidateFinancial(qc, [
            ["expense-plans"],
            ["expense-calendar"],
            ["insurance", "summary"],
            ["insurance", "premium-links"],
          ]);
        }}
      />

      <EditExpensePlanSheet
        plan={editingPlan}
        onClose={() => setEditingPlan(null)}
        onSaved={() => {
          setEditingPlan(null);
          void invalidateFinancial(qc, [
            ["expense-plans"],
            ["expense-calendar"],
            ["insurance", "summary"],
            ["insurance", "premium-links"],
          ]);
        }}
      />
    </div>
  );
}
