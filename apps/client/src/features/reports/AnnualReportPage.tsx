import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { DualBarChart, TrendLineChart } from "../../shared/Charts";
import {
  addKrw,
  currentMonthSeoul,
  formatKrw,
  formatKrwSigned,
  formatMonthShortKo,
  parseKrwBigInt,
} from "../../shared/format";
import { ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Amount, Fact, Facts, PageHeader, Section } from "../../shared/ui";

type Report = components["schemas"]["AnnualReportResponse"];

export function AnnualReportPage() {
  const thisYear = Number(currentMonthSeoul().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const query = useQuery({
    queryKey: ["annual-report", year],
    queryFn: () =>
      apiCall(() => apiClient.GET("/api/v1/reports/annual", { params: { query: { year } } })),
  });
  const report = query.data;

  return (
    <>
      <PageHeader title="연간 리포트" back="/more" />
      <div className="-ml-2.5 flex items-center pb-1">
        <button
          type="button"
          aria-label="이전 연도"
          disabled={year <= 2000}
          onClick={() => setYear((y) => y - 1)}
          className="sb-icon-btn"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <span className="min-w-16 text-center font-semibold tabular-nums">{year}년</span>
        <button
          type="button"
          aria-label="다음 연도"
          disabled={year >= thisYear}
          onClick={() => setYear((y) => y + 1)}
          className="sb-icon-btn"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>
      {query.isError && (
        <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
      )}
      {report ? <YearInReview report={report} /> : !query.isError && <ListSkeleton />}
    </>
  );
}

function YearInReview({ report }: { report: Report }) {
  const { year, medical } = report;
  const monthEnd = (month: string) => `${formatMonthShortKo(month, `${year}-01`)} 말`;
  // The change is counted from the first month of the year that has an amount.
  const known = report.months.filter((m) => m.net_assets_krw !== null);
  return (
    <div className="grid items-start gap-3.5 lg:grid-cols-2">
      <Section title="순자산">
        <Facts>
          {known.length > 1 ? (
            <Fact label={`${monthEnd(known[0]!.month)}보다`}>
              <span className="text-lg font-bold">
                {formatKrwSigned(report.net_assets_change_krw)}
              </span>
            </Fact>
          ) : (
            <Fact label="올해 변화">
              <span className="font-normal text-[var(--text-muted)]">두 달 넘게 적으면 보여요</span>
            </Fact>
          )}
        </Facts>
        <div className="pt-3 pb-2.5">
          <TrendLineChart
            points={report.months.map((m) => ({ label: m.month, valueKrw: m.net_assets_krw }))}
            ariaLabel={`${year}년 월별 순자산 추이`}
          />
        </div>
      </Section>

      <Section title="수입과 계획한 지출">
        <Facts>
          <Fact label="받은 수입">{formatKrw(report.total_actual_income_krw)}</Fact>
          <Fact label="그중 상여">{formatKrw(report.total_bonus_received_krw)}</Fact>
          <Fact label="계획한 소비">{formatKrw(report.annual_planned_spending_krw)}</Fact>
          <Fact label="계획한 대출 상환">{formatKrw(report.annual_planned_loan_krw)}</Fact>
          <Fact label="계획한 저축">{formatKrw(report.annual_planned_transfer_krw)}</Fact>
        </Facts>
        <div className="pt-3 pb-2.5">
          <DualBarChart
            items={report.months.map((m) => ({
              label: m.month,
              primaryKrw: m.actual_income_krw,
              secondaryKrw: addKrw([
                m.planned_spending_krw,
                m.planned_loan_krw,
                m.planned_transfer_krw,
              ]),
            }))}
            primaryLabel="받은 수입"
            secondaryLabel="계획한 지출"
            ariaLabel={`${year}년 월별 받은 수입과 계획한 지출`}
          />
        </div>
      </Section>

      <Section title="의료비와 보험금">
        <Facts>
          <Fact label="낸 의료비">{formatKrw(medical.net_medical_krw)}</Fact>
          <Fact label="받은 보험금">{formatKrw(medical.net_received_krw)}</Fact>
          {medical.recovery_percent !== null && (
            <Fact label="보험으로 돌려받은 비율">{medical.recovery_percent}%</Fact>
          )}
          <Fact label="카드 연회비">{formatKrw(report.annual_card_fees_krw)}</Fact>
        </Facts>
      </Section>

      {report.owners.length > 0 && (
        <Section title={`명의별 순자산, ${monthEnd(report.as_of_month)}`}>
          <OwnerShares owners={report.owners} />
        </Section>
      )}
    </div>
  );
}

function OwnerShares({ owners }: { owners: Report["owners"] }) {
  const largestFirst = owners
    .map((owner) => ({ ...owner, amount: parseKrwBigInt(owner.net_assets_krw) }))
    .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
  const total = largestFirst.reduce((sum, { amount }) => sum + amount, 0n);
  // Shares only read as parts of a whole while nobody is below zero.
  const comparable = total > 0n && largestFirst.every(({ amount }) => amount >= 0n);
  return (
    <ul className="sb-rows">
      {largestFirst.map((owner) => {
        const percent = comparable ? Number((owner.amount * 1000n) / total) / 10 : 0;
        return (
          <li key={owner.owner_member_id ?? owner.ownership_kind} className="py-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-medium">{owner.display_name}</span>
              <Amount krw={owner.net_assets_krw} />
            </div>
            {comparable && (
              <div className="mt-1.5 flex items-center gap-2.5">
                <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full">
                  <span
                    className="block h-full rounded-full bg-[var(--flow-spending)]"
                    style={{ width: `${percent}%` }}
                  />
                </span>
                <span className="w-12 text-right text-xs text-[var(--text-muted)] tabular-nums">
                  {percent.toFixed(1)}%
                </span>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
