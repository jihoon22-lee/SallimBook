import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  BarChart3,
  Bell,
  CalendarCheck2,
  Clock,
  CreditCard,
  ShieldAlert,
  TrendingUp,
  Wallet,
  Wrench,
} from "lucide-react";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { isNativeAuth, nativeAuth } from "../../platform/nativeAuth";
import { useAuth } from "../auth/AuthProvider";
import { useMonth } from "../../shared/MonthContext";
import {
  addKrw,
  currentMonthSeoul,
  ENTITY_LABEL_KO,
  formatKrw,
  formatKrwCompact,
  formatKrwSigned,
  formatMonthKo,
  formatRelativeKo,
  parseKrwBigInt,
} from "../../shared/format";
import {
  OwnerFilterBar,
  ownerMatches,
  personLabel,
  useHouseholdPeople,
} from "../../shared/OwnerFilterBar";
import type { OwnerFilterValue } from "../../shared/OwnerFilterBar";
import { TrendLineChart, ShareBar } from "../../shared/Charts";
import { Badge, ErrorBanner, PageSkeleton } from "../../shared/Skeleton";

const HOME_ACTION_KO: Record<string, string> = {
  create: "등록했어요",
  update: "수정했어요",
  delete: "삭제했어요",
  archive: "보관했어요",
  confirm: "마감했어요",
  reopen: "다시 열었어요",
  batch_update: "월말 잔액을 업데이트했어요",
  replace: "교체 기록을 남겼어요",
  receive: "입고 처리했어요",
  cancel: "취소했어요",
  submit: "주문했어요",
  correct: "정정했어요",
  void: "취소했어요",
};

function describeActivity(action: string, entityType: string): string {
  const entity = ENTITY_LABEL_KO[entityType] ?? entityType;
  const suffix = action.split(".").pop() ?? action;
  const verb = HOME_ACTION_KO[suffix] ?? "업데이트했어요";
  return `${entity}을(를) ${verb}`;
}

export function HomePage() {
  const { member } = useAuth();
  const { month } = useMonth();
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const currentMonth = currentMonthSeoul();
  const trendsTo = month > currentMonth ? currentMonth : month;

  const { data: people } = useHouseholdPeople();

  const overviewQuery = useQuery({
    queryKey: ["overview", month],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/household-overview", {
          params: { query: { month } },
        }),
      ),
  });

  const trendsQuery = useQuery({
    queryKey:
      ownerFilter === "all" ? ["trends", trendsTo, 12] : ["trends", trendsTo, 12, ownerFilter],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/household-trends", {
          params: {
            query: {
              to: trendsTo,
              months: 12,
              ...(ownerFilter === "all"
                ? {}
                : ownerFilter === "joint"
                  ? { ownership_kind: "joint" as const }
                  : { owner_member_id: ownerFilter }),
            },
          },
        }),
      ),
  });

  const overview = overviewQuery.data;

  // Filtered holdings summary by selected owner chip (respecting `included` policy)
  const filteredHoldings = useMemo(() => {
    const items = overview?.holdings.items ?? [];
    const matched = items.filter((item) =>
      ownerMatches(ownerFilter, item.owner_member_id, item.ownership_kind),
    );
    let assets = 0n;
    let liabilities = 0n;
    for (const it of matched) {
      if (!it.included) continue;
      const amt = parseKrwBigInt(it.owned_amount_krw);
      if (it.kind === "liability") liabilities += amt;
      else assets += amt;
    }
    return {
      items: matched,
      oldestBasis: matched
        .flatMap((it) => (it.included && it.basis_month ? [it.basis_month] : []))
        .sort()[0],
      missing: matched.filter((it) => it.included && it.owned_amount_krw == null).length,
      assetsKrw: assets.toString(),
      liabilitiesKrw: liabilities.toString(),
      netAssetsKrw: (assets - liabilities).toString(),
    };
  }, [overview, ownerFilter]);

  // Sync Android Home Screen Widget only for the current month
  useEffect(() => {
    if (!overview || !isNativeAuth() || overview.month !== currentMonth) return;
    const dueParts: string[] = [];
    if (overview.homecare && overview.homecare.overdue_count > 0) {
      dueParts.push(`교체 지연 ${overview.homecare.overdue_count}건`);
    } else if (overview.homecare && overview.homecare.due_soon_count > 0) {
      dueParts.push(`교체 예정 ${overview.homecare.due_soon_count}건`);
    }
    if (overview.insurance.documents_required_count > 0) {
      dueParts.push(`보험 서류 보완 ${overview.insurance.documents_required_count}건`);
    }
    void nativeAuth.updateWidgetData({
      netWorth: formatKrwCompact(overview.holdings.net_assets_krw),
      margin: formatKrwSigned(overview.plan.margin_after_transfers_krw),
      dueSummary: dueParts.length > 0 ? dueParts.join(" · ") : "오늘 챙길 일 완료",
      updatedLabel: `${formatMonthKo(overview.month)} 기준`,
    });
  }, [overview, currentMonth]);

  if (overviewQuery.isLoading && !overview) {
    return <PageSkeleton />;
  }

  if (overviewQuery.isError && !overview) {
    return (
      <ErrorBanner
        message={errorMessageKo(overviewQuery.error)}
        onRetry={() => void overviewQuery.refetch()}
      />
    );
  }

  if (!overview) return null;

  const { holdings, plan, insurance, investments, homecare } = overview;

  // Build "오늘 챙길 일" action list
  const todayTasks: Array<{
    id: string;
    title: string;
    detail: string;
    to: string;
    tone: "warning" | "danger" | "accent";
    icon: typeof Bell;
  }> = [];

  if (homecare && homecare.overdue_count > 0) {
    todayTasks.push({
      id: "hc-overdue",
      title: `소모품 교체 기한 경과 ${homecare.overdue_count}건`,
      detail: "원탭으로 교체 완료를 기록해 보세요.",
      to: "/homecare?tab=due",
      tone: "danger",
      icon: Wrench,
    });
  } else if (homecare && homecare.due_soon_count > 0) {
    todayTasks.push({
      id: "hc-soon",
      title: `곧 교체할 소모품 ${homecare.due_soon_count}건`,
      detail: "14일 안에 교체 예정인 항목이 있어요.",
      to: "/homecare?tab=due",
      tone: "warning",
      icon: Wrench,
    });
  }

  if (homecare && homecare.warranty_expiring_count > 0) {
    todayTasks.push({
      id: "hc-warranty",
      title: `가전 보증 만료 임박 ${homecare.warranty_expiring_count}건`,
      detail: "30일 내 보증이 끝나는 가전을 확인해 보세요.",
      to: "/homecare?tab=appliances",
      tone: "warning",
      icon: Bell,
    });
  }

  if (insurance.documents_required_count > 0) {
    todayTasks.push({
      id: "ins-docs",
      title: `서류 보완이 필요한 보험 청구 ${insurance.documents_required_count}건`,
      detail: "영수증이나 진단서를 바로 첨부할 수 있어요.",
      to: "/insurance",
      tone: "danger",
      icon: ShieldAlert,
    });
  }

  if (holdings.missing_count > 0 || holdings.stale_count > 0) {
    todayTasks.push({
      id: "asset-update",
      title: `이번 달 잔액 확인 필요 ${holdings.missing_count + holdings.stale_count}건`,
      detail: "한 화면에서 전월 유지·일괄 입력으로 30초 만에 정리해요.",
      to: "/assets?tab=monthly",
      tone: "accent",
      icon: Wallet,
    });
  }

  const trendPoints = (trendsQuery.data?.net_assets ?? []).map((p) => ({
    label: p.month,
    valueKrw: p.net_assets_krw ?? null,
  }));

  const GROUP_LABEL_KO: Record<string, string> = {
    accounts: "계좌",
    financial: "금융",
    real_estate: "부동산",
    deposit: "보증금",
    loan: "대출",
    other: "기타",
  };

  const plannedTotalKrw = addKrw([
    plan.spending_known_krw,
    plan.loan_known_krw,
    plan.transfer_known_krw,
  ]);
  const marginAfterBig = parseKrwBigInt(plan.margin_after_transfers_krw);

  return (
    <div className="space-y-5">
      {/* Greeting & Owner Filter */}
      <div className="space-y-3">
        <div className="flex items-end justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-[var(--accent-text)]">
              {formatMonthKo(overview.month)} 살림 현황
            </p>
            <h1 className="mt-0.5 text-2xl font-extrabold tracking-tight text-[var(--text)]">
              {member ? `${member.display_name}님, 안녕하세요` : "우리 집 살림 한눈에"}
            </h1>
          </div>
          <Link to="/reports/annual" className="sb-btn-secondary !min-h-9 !px-3 text-xs shrink-0">
            <BarChart3 className="h-3.5 w-3.5 text-[var(--accent)]" />
            연간 리포트
          </Link>
        </div>

        <OwnerFilterBar
          people={people}
          value={ownerFilter}
          onChange={setOwnerFilter}
          currentMemberId={member?.member_id}
        />
      </div>

      {/* Hero Card: Net Worth + 12-Month Trend */}
      <section className="sb-card p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-[var(--text-secondary)]">
                {ownerFilter === "all"
                  ? "우리 집 순자산"
                  : `${personLabel(people, ownerFilter === "joint" ? null : ownerFilter, ownerFilter === "joint" ? "joint" : "individual")} 순자산`}
              </span>
              {filteredHoldings.oldestBasis && filteredHoldings.oldestBasis !== overview.month && (
                <Badge tone="neutral">일부 {filteredHoldings.oldestBasis} 기준</Badge>
              )}
            </div>
            <p className="mt-1 text-3xl font-extrabold tracking-tight text-[var(--text)] tabular-nums sm:text-4xl">
              {formatKrw(
                ownerFilter === "all" ? holdings.net_assets_krw : filteredHoldings.netAssetsKrw,
              )}
            </p>
            <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs text-[var(--text-secondary)] tabular-nums">
              <span>
                총자산{" "}
                <strong className="font-semibold text-[var(--text)]">
                  {formatKrw(
                    ownerFilter === "all" ? holdings.assets_krw : filteredHoldings.assetsKrw,
                  )}
                </strong>
              </span>
              <span>
                총부채{" "}
                <strong className="font-semibold text-[var(--danger)]">
                  {formatKrw(
                    ownerFilter === "all"
                      ? holdings.liabilities_krw
                      : filteredHoldings.liabilitiesKrw,
                  )}
                </strong>
              </span>
            </div>
          </div>

          <div className="flex gap-2">
            <Link to="/assets?tab=monthly" className="sb-btn-primary !min-h-10 !px-4 text-xs">
              월말 잔액 업데이트
            </Link>
            <Link to="/assets?tab=compare" className="sb-btn-secondary !min-h-10 !px-3.5 text-xs">
              월간 비교
            </Link>
          </div>
        </div>

        <details className="text-sm">
          <summary className="cursor-pointer font-semibold text-[var(--accent-text)]">
            순자산 계산 근거 · {filteredHoldings.items.length}건
            {filteredHoldings.missing > 0 ? ` · 미입력 ${filteredHoldings.missing}건` : ""}
          </summary>
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            선택한 월말에 보유한 항목의 최근 입력값을 사용해요. 계좌는 연결 자산에 한 번만 반영해요.
          </p>
          <ul className="mt-2 divide-y divide-[var(--border)]">
            {filteredHoldings.items.map((it) => (
              <li key={it.asset_id} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="min-w-0 break-all">
                  {it.name}
                  <small className="block text-[var(--text-muted)]">
                    {it.basis_month ?? "입력 전"} ·{" "}
                    {it.amount_basis === "whole" && it.input_amount_krw != null
                      ? `${formatKrw(it.input_amount_krw)} × 지분 ${it.household_share}`
                      : "가계 보유액"}
                    {it.stale ? " · 최근 확인 필요" : ""}
                  </small>
                </span>
                <span className="tabular-nums">
                  {it.included ? (it.kind === "liability" ? "차감 " : "포함 ") : "제외 "}
                  {formatKrw(it.owned_amount_krw)}
                </span>
              </li>
            ))}
          </ul>
        </details>
        {/* Asset Category Mix Bar */}
        {ownerFilter === "all" && holdings.groups.length > 0 && (
          <ShareBar
            items={holdings.groups
              .filter((g) => g.group !== "loan")
              .map((g) => ({
                label: GROUP_LABEL_KO[g.group] ?? g.group,
                valueKrw: g.assets_krw,
              }))}
          />
        )}

        {/* 12-Month Net Worth Interactive Chart */}
        {trendsQuery.isError && (
          <ErrorBanner
            message={errorMessageKo(trendsQuery.error)}
            onRetry={() => void trendsQuery.refetch()}
          />
        )}
        {trendPoints.some((pt) => pt.valueKrw !== null) && (
          <div className="border-t border-[var(--border)] pt-4">
            <TrendLineChart
              points={trendPoints}
              ariaLabel="최근 12개월 순자산 추이"
              primaryLabel="순자산"
            />
          </div>
        )}
      </section>

      {/* Two-Column Row: Monthly Plan Margin + Today's Tasks */}
      <div className="grid gap-4 md:grid-cols-2">
        {/* Monthly Plan Margin */}
        <section className="sb-card p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CalendarCheck2 className="h-4.5 w-4.5 text-[var(--accent)]" />
                <h2 className="text-base font-bold text-[var(--text)]">
                  {month === currentMonth ? "이번 달" : formatMonthKo(month)} 지출 계획 & 여유
                </h2>
              </div>
              <Link
                to="/living?tab=calendar"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-text)] hover:underline"
              >
                납부 일정 <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <div>
              <p className="text-xs text-[var(--text-muted)]">
                현재 예상 수입 - {plan.as_of} 기준 지출·대출·저축
              </p>
              <p
                className={`mt-0.5 text-2xl font-extrabold tabular-nums ${
                  marginAfterBig < 0n ? "text-[var(--danger)]" : "text-[var(--accent-text)]"
                }`}
              >
                {formatKrwSigned(plan.margin_after_transfers_krw)}
              </p>
            </div>

            <details className="text-xs text-[var(--text-muted)]">
              <summary className="cursor-pointer font-medium text-[var(--accent-text)]">
                월 예상 여유 계산 근거
              </summary>
              <p className="mt-2 leading-5">
                현재 예상 수입 {formatKrw(plan.expected_income_known_krw)}에서 소비{" "}
                {formatKrw(plan.spending_known_krw)}, 대출 {formatKrw(plan.loan_known_krw)},
                저축·이체 {formatKrw(plan.transfer_known_krw)}를 차감해요. 제외한 계획은{" "}
                {formatKrw(plan.excluded_known_krw)}예요.
              </p>
            </details>
            {(plan.expected_income_unknown_count > 0 ||
              plan.planned_unknown_count > 0 ||
              plan.unconverted_count > 0) && (
              <p className="text-xs text-[var(--text-secondary)]">
                일부 금액만 반영했어요. 수입 미정 {plan.expected_income_unknown_count}건 · 지출 미정{" "}
                {plan.planned_unknown_count}건 · 월 환산 불가 {plan.unconverted_count}건
              </p>
            )}
            <div className="grid grid-cols-2 gap-2.5 pt-1 text-xs">
              <div className="sb-card-subtle p-3">
                <p className="text-[var(--text-muted)]">예상 수입</p>
                <p className="mt-1 text-sm font-bold text-[var(--text)] tabular-nums">
                  {formatKrw(plan.expected_income_known_krw)}
                </p>
              </div>
              <div className="sb-card-subtle p-3">
                <p className="text-[var(--text-muted)]">계획 지출·대출·저축</p>
                <p className="mt-1 text-sm font-bold text-[var(--text)] tabular-nums">
                  {formatKrw(plannedTotalKrw)}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-xs text-[var(--text-muted)] tabular-nums">
            <span>
              소비 {formatKrwCompact(plan.spending_known_krw)} · 대출{" "}
              {formatKrwCompact(plan.loan_known_krw)} · 저축{" "}
              {formatKrwCompact(plan.transfer_known_krw)}
            </span>
            <Link
              to="/living"
              className="font-semibold text-[var(--text-secondary)] hover:underline"
            >
              계획 관리
            </Link>
          </div>
        </section>

        {/* Today's Action Banner */}
        <section className="sb-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bell className="h-4.5 w-4.5 text-[var(--accent)]" />
              <h2 className="text-base font-bold text-[var(--text)]">오늘 챙길 일</h2>
            </div>
            {todayTasks.length > 0 && <Badge tone="warning">{todayTasks.length}건</Badge>}
          </div>

          {todayTasks.length === 0 ? (
            <div className="sb-card-subtle flex flex-col items-center justify-center py-8 text-center">
              <p className="text-sm font-semibold text-[var(--text)]">오늘은 확인할 일이 없어요</p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                소모품 교체, 보험 서류, 월말 잔액을 기준으로 확인했어요.
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {todayTasks.map((task) => {
                const TaskIcon = task.icon;
                return (
                  <li key={task.id}>
                    <Link
                      to={task.to}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3 transition-colors hover:bg-[var(--surface-subtle)]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                            task.tone === "danger"
                              ? "bg-[var(--danger-soft)] text-[var(--danger)]"
                              : task.tone === "warning"
                                ? "bg-[var(--warning-soft)] text-[var(--warning)]"
                                : "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                          }`}
                        >
                          <TaskIcon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[var(--text)]">
                            {task.title}
                          </p>
                          <p className="truncate text-xs text-[var(--text-muted)]">{task.detail}</p>
                        </div>
                      </div>
                      <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Summary Tiles Row: Investments, Insurance, Cards */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Link
          to="/assets"
          className="sb-card p-4 transition-colors hover:border-[var(--accent)]/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-muted)]">투자·연금 계좌</span>
            <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <p className="mt-2 text-lg font-extrabold text-[var(--text)] tabular-nums">
            {formatKrw(investments.value_krw)}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            {investments.count}개 계좌
            {investments.return_percent !== null && investments.return_percent !== undefined
              ? ` · 수익률 ${investments.return_percent}%`
              : ""}
          </p>
        </Link>

        <Link
          to="/insurance"
          className="sb-card p-4 transition-colors hover:border-[var(--accent)]/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-muted)]">보험 & 청구</span>
            <ShieldAlert className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <p className="mt-2 text-lg font-extrabold text-[var(--text)] tabular-nums">
            계약 {insurance.active_policy_count}건
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            진행 사건 {insurance.open_case_count}건 · 청구 진행 {insurance.claims_in_progress_count}
            건
          </p>
        </Link>

        <Link
          to="/living?tab=cards"
          className="sb-card p-4 transition-colors hover:border-[var(--accent)]/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-muted)]">등록된 카드</span>
            <CreditCard className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <p className="mt-2 text-lg font-extrabold text-[var(--text)] tabular-nums">
            {overview.cards.count}장
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            카드번호·CVC 바로 확인 및 복사
          </p>
        </Link>
      </div>

      {/* Spouse Recent Activity Feed */}
      <section className="sb-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="h-4.5 w-4.5 text-[var(--accent)]" />
            <h2 className="text-base font-bold text-[var(--text)]">우리 집 최근 활동</h2>
          </div>
          <Link
            to="/activity"
            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-text)] hover:underline"
          >
            전체 보기 <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {(overview.recent_activity ?? []).length === 0 ? (
          <p className="py-4 text-center text-sm text-[var(--text-muted)]">
            아직 기록된 최근 활동이 없어요.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--border)]/70">
            {(overview.recent_activity ?? []).slice(0, 5).map((act) => (
              <li key={act.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <span className="font-medium text-[var(--text)]">
                    {describeActivity(act.action, act.entity_type)}
                  </span>
                </div>
                <span className="shrink-0 text-xs text-[var(--text-muted)] tabular-nums">
                  {formatRelativeKo(act.occurred_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
