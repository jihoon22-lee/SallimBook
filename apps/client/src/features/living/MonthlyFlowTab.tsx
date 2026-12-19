import { currentMonthSeoul, parseKrwBigInt, addKrw } from "../../shared/format";
import { useQuery } from "@tanstack/react-query";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { PageSkeleton, ErrorBanner } from "../../shared/Skeleton";
import { Wallet } from "lucide-react";
import { DualBarChart } from "../../shared/Charts";

export function MonthlyFlowTab({ month }: { month: string }) {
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
