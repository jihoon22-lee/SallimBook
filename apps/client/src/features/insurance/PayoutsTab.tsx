import { useQuery } from "@tanstack/react-query";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { PageSkeleton, ErrorBanner, EmptyState } from "../../shared/Skeleton";
import { ShieldCheck } from "lucide-react";
import { formatDateKo, formatKrw } from "../../shared/format";

export function PayoutsTab() {
  const query = useQuery({
    queryKey: ["insurance", "payouts"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/payouts", {
            params: { query: { cursor, limit: 100 } },
          }),
        ),
      ),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  }

  const items = query.data?.items ?? [];

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<ShieldCheck className="h-6 w-6" />}
        title="아직 수령한 보험금 기록이 없어요"
        description="보험 사건 상세에서 청구별로 보험금 수령을 바로 기록할 수 있어요."
      />
    );
  }

  return (
    <div className="sb-card divide-y divide-[var(--border)]/70">
      {items.map((p) => (
        <div key={p.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-[var(--text)]">
              {p.insurer_note || "보험금 수령"}
            </p>
            <p className="text-xs text-[var(--text-muted)]">
              {formatDateKo(p.cash.occurred_on)}
              {p.cash.note ? ` · ${p.cash.note}` : ""}
            </p>
          </div>
          <span className="shrink-0 text-sm font-extrabold text-[var(--positive)] tabular-nums">
            +{formatKrw(p.cash.amount_krw)}
          </span>
        </div>
      ))}
    </div>
  );
}
