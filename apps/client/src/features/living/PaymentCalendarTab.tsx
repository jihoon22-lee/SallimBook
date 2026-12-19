import {
  type OwnerFilterValue,
  useHouseholdPeople,
  ownerMatches,
  personLabel,
} from "../../shared/OwnerFilterBar";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import {
  apiCall,
  apiClient,
  ApiError,
  newIdempotencyKey,
  errorMessageKo,
} from "../../platform/api";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { type components } from "@sallimbook/api-client";
import {
  todaySeoul,
  addKrw,
  parseKrwBigInt,
  formatMonthKo,
  formatKrw,
  formatDateKo,
} from "../../shared/format";
import { PageSkeleton, ErrorBanner, EmptyState, Badge } from "../../shared/Skeleton";
import { CalendarCheck2, CheckCircle2, Circle } from "lucide-react";

export function PaymentCalendarTab({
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

  const toggleMutation = useWriteMutation({
    mutationFn: async (item: components["schemas"]["PlanCalendarItem"]) => {
      if (item.checked) {
        const id = item.check_id,
          version = item.check_version;
        if (!id || !version) throw new ApiError(409, "VERSION_CONFLICT");
        return apiCall(() =>
          apiClient.DELETE("/api/v1/expense-plans/{plan_id}/paid-check", {
            params: {
              path: { plan_id: item.rule_id },
              query: { month, check_id: id },
              header: { "If-Match": `"${version}"`, "Idempotency-Key": newIdempotencyKey() },
            },
          }),
        );
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/expense-plans/{plan_id}/paid-check", {
          params: {
            path: { plan_id: item.rule_id },
            header: { "Idempotency-Key": newIdempotencyKey() },
          },
          body: { month, paid_on: todaySeoul() },
        }),
      );
    },
    onSuccess: async (_res, item) => {
      void qc.invalidateQueries({ queryKey: ["activity"] });
      await qc.invalidateQueries({ queryKey: ["expense-calendar", month] });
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
              disabled={toggleMutation.disabled}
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
