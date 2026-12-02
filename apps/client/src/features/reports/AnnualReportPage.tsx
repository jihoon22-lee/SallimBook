import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  HeartPulse,
  TrendingUp,
} from "lucide-react";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import {
  addKrw,
  currentMonthSeoul,
  formatKrw,
  formatKrwSigned,
  parseKrwBigInt,
} from "../../shared/format";
import { DualBarChart, ShareBar, TrendLineChart } from "../../shared/Charts";
import { ErrorBanner, PageSkeleton } from "../../shared/Skeleton";

export function AnnualReportPage() {
  const defaultYear = Number(currentMonthSeoul().slice(0, 4)) || 2026;
  const [year, setYear] = useState(defaultYear);

  const query = useQuery({
    queryKey: ["annual-report", year],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/reports/annual", {
          params: { query: { year } },
        }),
      ),
  });

  const report = query.data;
  const netChangeBig = parseKrwBigInt(report?.net_assets_change_krw);
  const netPoints = (report?.months ?? [])
    .filter((m) => m.net_assets_krw !== null && m.net_assets_krw !== undefined)
    .map((m) => ({
      label: m.month,
      valueKrw: m.net_assets_krw!,
    }));

  const flowItems = (report?.months ?? []).map((m) => ({
    label: m.month,
    primaryKrw: m.actual_income_krw,
    secondaryKrw: addKrw([m.planned_spending_krw, m.planned_loan_krw, m.planned_transfer_krw]),
  }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--accent-text)]">
            <BarChart3 className="h-4 w-4" />
            연간 가계 결산 리포트
          </div>
          <h1 className="mt-0.5 text-2xl font-extrabold tracking-tight text-[var(--text)]">
            {year}년 우리 집 결산
          </h1>
        </div>

        <div className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-1 py-1">
          <button
            type="button"
            aria-label="이전 연도"
            onClick={() => setYear((y) => Math.max(2000, y - 1))}
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--surface-subtle)]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-[4.5rem] text-center text-sm font-bold tabular-nums">
            {year}년
          </span>
          <button
            type="button"
            aria-label="다음 연도"
            disabled={year >= defaultYear}
            onClick={() => setYear((y) => Math.min(defaultYear, y + 1))}
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--surface-subtle)] disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {query.isLoading && <PageSkeleton />}
      {query.isError && (
        <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
      )}

      {report && (
        <>
          {/* KPI Row */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sb-card p-4">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>연간 순자산 변화</span>
                <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
              </div>
              <p
                className={`mt-1.5 text-xl font-extrabold tabular-nums ${
                  netChangeBig > 0n
                    ? "text-[var(--positive)]"
                    : netChangeBig < 0n
                      ? "text-[var(--danger)]"
                      : "text-[var(--text)]"
                }`}
              >
                {report.net_assets_change_krw !== null
                  ? formatKrwSigned(report.net_assets_change_krw)
                  : "데이터 부족"}
              </p>
              <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
                말일 기준 {formatKrw(report.end_net_assets_krw)}
              </p>
            </div>

            <div className="sb-card p-4">
              <span className="text-xs text-[var(--text-muted)]">연간 실제 수입</span>
              <p className="mt-1.5 text-xl font-extrabold text-[var(--text)] tabular-nums">
                {formatKrw(report.total_actual_income_krw)}
              </p>
              <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
                상여 수령 {formatKrw(report.total_bonus_received_krw)} 포함
              </p>
            </div>

            <div className="sb-card p-4">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>연간 의료비 & 보험 회수</span>
                <HeartPulse className="h-4 w-4 text-[var(--accent)]" />
              </div>
              <p className="mt-1.5 text-xl font-extrabold text-[var(--text)] tabular-nums">
                {report.medical.recovery_percent !== null
                  ? `회수율 ${report.medical.recovery_percent}%`
                  : formatKrw(report.medical.net_medical_krw)}
              </p>
              <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
                지출 {formatKrw(report.medical.net_medical_krw)} · 수령{" "}
                {formatKrw(report.medical.net_received_krw)}
              </p>
            </div>

            <div className="sb-card p-4">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>연간 카드 연회비 합계</span>
                <CreditCard className="h-4 w-4 text-[var(--accent)]" />
              </div>
              <p className="mt-1.5 text-xl font-extrabold text-[var(--text)] tabular-nums">
                {formatKrw(report.annual_card_fees_krw)}
              </p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">활성 카드 연회비 기준</p>
            </div>
          </div>

          {/* 12-Month Net Worth Chart */}
          <section className="sb-card p-5 space-y-3">
            <h2 className="text-base font-bold text-[var(--text)]">{year}년 월별 순자산 추이</h2>
            <TrendLineChart
              points={netPoints}
              ariaLabel={`${year}년 월별 순자산 추이`}
              primaryLabel="순자산"
            />
          </section>

          {/* 12-Month Income vs Plan Chart */}
          <section className="sb-card p-5 space-y-3">
            <h2 className="text-base font-bold text-[var(--text)]">월별 실제 수입 vs 계획 지출</h2>
            <DualBarChart
              items={flowItems}
              primaryLabel="실제 수입"
              secondaryLabel="계획 지출·대출·저축"
              ariaLabel={`${year}년 월별 수입 대비 계획 지출`}
            />
          </section>

          {/* Per-Owner Net Worth Breakdown */}
          {report.owners.length > 0 && (
            <section className="sb-card p-5 space-y-4">
              <h2 className="text-base font-bold text-[var(--text)]">가족·소유자별 순자산 비중</h2>
              <ShareBar
                items={report.owners.map((o) => ({
                  label: o.display_name,
                  valueKrw: o.net_assets_krw,
                }))}
              />
              <div className="divide-y divide-[var(--border)]/70">
                {report.owners.map((o) => (
                  <div
                    key={`${o.ownership_kind}-${o.owner_member_id ?? "joint"}`}
                    className="flex items-center justify-between gap-3 py-2.5 text-sm"
                  >
                    <div>
                      <span className="font-semibold text-[var(--text)]">{o.display_name}</span>
                      <span className="ml-2 text-xs text-[var(--text-muted)]">
                        {o.included_count}개 항목
                      </span>
                    </div>
                    <strong className="font-bold text-[var(--text)] tabular-nums">
                      {formatKrw(o.net_assets_krw)}
                    </strong>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
