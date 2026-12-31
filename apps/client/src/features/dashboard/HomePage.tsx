import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { isNativeAuth, nativeAuth } from "../../platform/nativeAuth";
import { ActivityRows } from "../../shared/ActivityRows";
import { FlowBar, FlowLegend, Sparkline } from "../../shared/Charts";
import {
  currentMonthSeoul,
  dayParts,
  formatDaysLeftKo,
  formatKrw,
  formatKrwCompact,
  formatKrwMan,
  formatKrwSigned,
  formatKrwManWon,
  formatKrwUnits,
  formatMonthKo,
  formatMonthShortKo,
  addKrw,
  parseKrwBigInt,
} from "../../shared/format";
import { useMonth } from "../../shared/MonthContext";
import { useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { overviewOptions } from "../../shared/overviewQuery";
import type { Overview } from "../../shared/overviewQuery";
import { ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import {
  Amount,
  DayLead,
  MonthStepper,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
} from "../../shared/ui";

export function HomePage() {
  const currentMonth = currentMonthSeoul();
  const overviewQuery = useQuery(overviewOptions(currentMonth));
  const overview = overviewQuery.data;
  // Names in the activity list come from here.
  const { data: people } = useHouseholdPeople();
  useHomeWidget(overview);

  return (
    <>
      <PageHeader title="살림북" />
      {overview ? (
        <div className="grid items-start gap-3.5 pt-1 lg:grid-cols-2">
          <div className="space-y-3.5">
            <NetWorth overview={overview} />
            <LeftOver />
            <UpcomingPayments overview={overview} />
          </div>
          <div className="space-y-3.5">
            <Attention items={overview.attention} />
            <Section
              title="우리 집 최근 활동"
              aside={<SectionLink to="/activity">전체 보기</SectionLink>}
            >
              {overview.recent_activity?.length ? (
                <ActivityRows people={people} events={overview.recent_activity.slice(0, 5)} />
              ) : (
                <p className="py-3 text-[var(--text-muted)]">아직 기록된 활동이 없어요.</p>
              )}
            </Section>
          </div>
        </div>
      ) : overviewQuery.isError ? (
        <ErrorBanner
          message={errorMessageKo(overviewQuery.error)}
          onRetry={() => void overviewQuery.refetch()}
        />
      ) : (
        <ListSkeleton />
      )}
    </>
  );
}

function SectionLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="sb-inline-btn text-xs">
      {children}
    </Link>
  );
}

function NetWorth({ overview }: { overview: Overview }) {
  const { holdings } = overview;
  const trends = useQuery({
    queryKey: ["trends", overview.month, 13],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/household-trends", {
          params: { query: { to: overview.month, months: 13 } },
        }),
      ),
  });
  const points = trends.data?.net_assets ?? [];
  // Only the end of last year is a fair start: while accounts were still being registered, the
  // total grew without anybody saving anything.
  const lastYearEnd = `${Number(overview.month.slice(0, 4)) - 1}-12`;
  const base = points.find((p) => p.month === lastYearEnd)?.net_assets_krw;
  const change =
    base == null
      ? null
      : (parseKrwBigInt(holdings.net_assets_krw) - parseKrwBigInt(base)).toString();
  const figures = [
    {
      label: "자산",
      text: formatKrwMan(holdings.assets_krw),
      exact: formatKrw(holdings.assets_krw),
    },
    {
      label: "부채",
      text: formatKrwMan(holdings.liabilities_krw),
      exact: formatKrw(holdings.liabilities_krw),
    },
    ...(change === null
      ? []
      : [{ label: "올해", text: formatKrwMan(change, true), exact: formatKrwSigned(change) }]),
  ];

  return (
    <div>
      <Link
        to="/assets"
        className="block rounded-[1.125rem] bg-[var(--hero)] px-5 pt-5 pb-4 text-white"
      >
        <span className="text-sm text-white/80">우리 집 순자산</span>
        <span className="flex items-end gap-3">
          <strong className="max-w-full shrink-0 text-3xl font-bold tracking-tight">
            <span aria-hidden>{formatKrwManWon(holdings.net_assets_krw)}</span>
            <span className="sr-only">{formatKrw(holdings.net_assets_krw)}</span>
          </strong>
          {/* The chart takes the room the amount leaves, and goes away before it is a speck. */}
          <span className="@container flex min-w-0 flex-1 justify-end">
            <Sparkline
              values={points.map((p) => p.net_assets_krw)}
              className="mb-1 @max-[3rem]:hidden"
            />
          </span>
        </span>
        <dl className="mt-4 flex flex-wrap justify-between gap-x-4 gap-y-1 border-t border-white/20 pt-3 text-sm">
          {figures.map((figure) => (
            <div key={figure.label} className="flex gap-1.5">
              <dt className="text-white/80">{figure.label}</dt>
              <dd aria-label={figure.exact} className="font-semibold tabular-nums">
                {figure.text}
              </dd>
            </div>
          ))}
        </dl>
      </Link>
      <BasisNote overview={overview} />
    </div>
  );
}

/** Says once, quietly, which month the amounts are from and what has no amount yet. */
function BasisNote({ overview }: { overview: Overview }) {
  const { holdings, month } = overview;
  if (holdings.item_count === 0)
    return <QuietLink to="/assets">계좌나 자산을 등록하면 순자산이 보여요.</QuietLink>;
  const included = holdings.items.filter((item) => item.included);
  const months = included.flatMap((item) => (item.basis_month ? [item.basis_month] : [])).sort();
  const oldest = months[0];
  const missing = included.filter((item) => item.owned_amount_krw === null);
  const notes = [
    oldest &&
      oldest !== month &&
      (oldest === months.at(-1)
        ? `${formatMonthShortKo(oldest, month)}에 적은 금액 기준이에요.`
        : `일부는 ${formatMonthShortKo(oldest, month)}에 적은 금액이에요.`),
    missing.length === 1
      ? `${missing[0]!.name} 금액은 아직 없어요.`
      : missing.length > 1 && `금액이 없는 항목이 ${missing.length}개 있어요.`,
  ].filter(Boolean);
  if (notes.length === 0) return null;
  return <QuietLink to="/assets?tab=monthly">{notes.join(" ")}</QuietLink>;
}

function QuietLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="-mb-2 flex min-h-11 items-center px-1.5 py-2 text-xs text-[var(--text-muted)]"
    >
      {children}
    </Link>
  );
}

/** Expected income minus planned spending, loans and saving for the chosen month. */
function LeftOver() {
  const { month } = useMonth();
  const query = useQuery({ ...overviewOptions(month), placeholderData: keepPreviousData });
  const current = currentMonthSeoul();
  // The month before bridges a short load. Offline nothing follows it, so it is not shown for this.
  const waiting = query.isPlaceholderData && query.fetchStatus === "paused";
  const plan = waiting ? undefined : query.data?.plan;
  const title = `${month === current ? "이번 달" : formatMonthShortKo(month, current)} 남는 돈`;
  if (!plan) {
    return (
      <Section title={title} aside={<MonthStepper />} className="pb-4">
        {query.isError ? (
          <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
        ) : query.fetchStatus === "paused" ? (
          <p className="py-3 text-[var(--text-muted)]">연결하면 이 달 금액을 볼 수 있어요.</p>
        ) : (
          <div className="sb-skeleton h-24" />
        )}
      </Section>
    );
  }
  const parts = [
    { label: "소비", krw: plan.spending_known_krw, color: "var(--flow-spending)" },
    { label: "대출", krw: plan.loan_known_krw, color: "var(--flow-loan)" },
    { label: "저축", krw: plan.transfer_known_krw, color: "var(--flow-saving)" },
  ];
  const noIncome = plan.expected_income_count === plan.expected_income_unknown_count;
  const planned = addKrw(parts.map((part) => part.krw));
  const left = noIncome ? planned : plan.margin_after_transfers_krw;
  const unknown = [
    plan.expected_income_unknown_count > 0 && `수입 ${plan.expected_income_unknown_count}건`,
    plan.planned_unknown_count > 0 && `지출 ${plan.planned_unknown_count}건`,
  ].filter(Boolean);
  const notes = [
    noIncome
      ? "예상 수입을 등록하면 남는 돈이 보여요."
      : unknown.length > 0 && `금액을 모르는 ${unknown.join(", ")}은 빼고 계산했어요.`,
    plan.unconverted_count > 0 &&
      `며칠마다 내는 ${plan.unconverted_count}건은 한 달 금액이 없어서 뺐어요.`,
  ].filter(Boolean);

  return (
    <Section
      title={noIncome ? title.replace("남는 돈", "나갈 돈") : title}
      aside={<MonthStepper />}
      className="pb-4"
    >
      <Link
        to={noIncome ? "/living?tab=income" : "/living"}
        className={`block ${query.isPlaceholderData ? "opacity-50" : ""}`}
      >
        <strong
          className={`block text-2xl font-bold tracking-tight ${
            parseKrwBigInt(left) < 0n ? "text-[var(--danger)]" : ""
          }`}
        >
          {formatKrwUnits(left)}
        </strong>
        <div className="mt-2.5 mb-2">
          <FlowBar parts={parts} totalKrw={plan.expected_income_known_krw} />
        </div>
        <FlowLegend parts={parts}>
          {!noIncome && (
            <div className="flex gap-1.5">
              {/* Whatever month is chosen, the income is the one expected today. */}
              <dt>{month === current ? "예상 수입" : "지금 예상 수입"}</dt>
              <dd
                aria-label={formatKrw(plan.expected_income_known_krw)}
                className="font-semibold text-[var(--text)] tabular-nums"
              >
                {formatKrwMan(plan.expected_income_known_krw)}
              </dd>
            </div>
          )}
        </FlowLegend>
        {notes.length > 0 && (
          <span className="mt-2 block text-xs text-[var(--text-muted)]">{notes.join(" ")}</span>
        )}
      </Link>
    </Section>
  );
}

function UpcomingPayments({ overview }: { overview: Overview }) {
  const upcoming = overview.upcoming_payments;
  if (!upcoming) return null;
  return (
    <Section
      title="곧 나갈 돈"
      aside={
        <SectionLink to="/living?tab=calendar">
          {upcoming.count === 0 ? (
            "납부 일정"
          ) : (
            <span className="font-normal text-[var(--text-secondary)] tabular-nums">
              7일 안 {upcoming.count}건 {formatKrw(upcoming.known_krw)}
            </span>
          )}
        </SectionLink>
      }
    >
      {upcoming.items.length === 0 ? (
        <p className="py-3 text-[var(--text-muted)]">7일 안에 나갈 돈이 없어요.</p>
      ) : (
        <Rows>
          {upcoming.items.slice(0, 4).map((item) => (
            <Row
              key={`${item.rule_id}-${item.due_date}`}
              lead={<DayLead {...dayParts(item.due_date)} />}
              title={item.title}
              sub={item.payment_method_name}
              amount={<Amount krw={item.expected_amount_krw} empty="금액 미정" />}
              to={`/living?tab=calendar&month=${item.month}&focus=${item.rule_id}`}
            />
          ))}
        </Rows>
      )}
    </Section>
  );
}

function Attention({ items }: { items: Overview["attention"] | undefined }) {
  const [all, setAll] = useState(false);
  if (!items) return null;
  const shown = all ? items : items.slice(0, 5);
  return (
    <Section title="챙길 일">
      {items.length === 0 ? (
        <p className="py-3 text-[var(--text-muted)]">지금 챙길 일이 없어요.</p>
      ) : (
        <Rows>
          {shown.map((item) => (
            <Row
              key={`${item.kind}-${item.id}`}
              title={item.title}
              sub={item.detail}
              end={
                <Status
                  tone={
                    item.kind === "claim_documents" || (item.days_left ?? 0) < 0
                      ? "danger"
                      : "neutral"
                  }
                >
                  {item.kind === "claim_documents"
                    ? "서류 보완"
                    : formatDaysLeftKo(item.days_left ?? 0)}
                </Status>
              }
              to={item.route}
              chevron
            />
          ))}
        </Rows>
      )}
      {items.length > shown.length && (
        <button type="button" className="sb-btn-ghost w-full" onClick={() => setAll(true)}>
          {items.length - shown.length}건 더 보기
        </button>
      )}
    </Section>
  );
}

/** The Android widget always shows the running month with general wording only. */
function useHomeWidget(overview: Overview | undefined) {
  useEffect(() => {
    if (!overview || !isNativeAuth()) return;
    const { homecare, insurance } = overview;
    const due = [
      homecare?.overdue_count
        ? `교체 지연 ${homecare.overdue_count}건`
        : homecare?.due_soon_count
          ? `교체 예정 ${homecare.due_soon_count}건`
          : "",
      insurance.documents_required_count > 0
        ? `보험 서류 보완 ${insurance.documents_required_count}건`
        : "",
    ].filter(Boolean);
    void nativeAuth.updateWidgetData({
      netWorth: formatKrwCompact(overview.holdings.net_assets_krw),
      margin: formatKrwSigned(overview.plan.margin_after_transfers_krw),
      dueSummary: due.length > 0 ? due.join(" · ") : "오늘 챙길 일 완료",
      updatedLabel: `${formatMonthKo(overview.month)} 기준`,
    });
  }, [overview]);
}
