import { useQuery } from "@tanstack/react-query";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { DualBarChart } from "../../shared/Charts";
import { addKrw, currentMonthSeoul, formatKrwMan, parseKrwBigInt } from "../../shared/format";
import { ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Row, Rows, Section } from "../../shared/ui";

/** Received income beside planned spending for the last twelve months. */
export function MonthlyFlowTab() {
  const to = currentMonthSeoul();
  const query = useQuery({
    queryKey: ["trends", to, 12],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/household-trends", { params: { query: { to, months: 12 } } }),
      ),
  });

  if (!query.data) {
    return query.isError ? (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const items = query.data.plan.map((month) => {
    // Without anything received, the month shows what was expected and says so.
    const expected =
      parseKrwBigInt(month.actual_income_krw) === 0n && parseKrwBigInt(month.income_known_krw) > 0n;
    return {
      label: month.month,
      primaryKrw: expected ? month.income_known_krw : month.actual_income_krw,
      expectedLabel: expected ? "예상 수입" : undefined,
      secondaryKrw: addKrw([
        month.spending_known_krw,
        month.loan_known_krw,
        month.transfer_known_krw,
      ]),
      detail: (
        <p className="sb-row-sub mt-1 pl-4.5 tabular-nums">
          <span>소비 {formatKrwMan(month.spending_known_krw)}</span>
          <span>대출 {formatKrwMan(month.loan_known_krw)}</span>
          <span>저축·이체 {formatKrwMan(month.transfer_known_krw)}</span>
        </p>
      ),
    };
  });

  return (
    <div className="space-y-3.5">
      <Section title="최근 12개월" className="pb-4">
        <div className="mt-2">
          <DualBarChart
            items={items}
            primaryLabel="받은 수입"
            secondaryLabel="계획한 지출"
            ariaLabel="최근 12개월의 수입과 계획한 지출"
          />
        </div>
        {items.some((item) => item.expectedLabel) && (
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            연한 막대는 받은 기록이 없는 달이라 예상 수입으로 그렸어요.
          </p>
        )}
      </Section>
      <Section title="더 길게 보기">
        <Rows>
          <Row
            title="연간 리포트"
            sub="한 해의 순자산과 수입, 의료비"
            to="/reports/annual"
            chevron
          />
        </Rows>
      </Section>
    </div>
  );
}
