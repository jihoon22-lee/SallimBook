import {
  type OwnerFilterValue,
  useHouseholdPeople,
  ownerMatches,
  personLabel,
} from "../../shared/OwnerFilterBar";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import { useAuth } from "../auth/AuthProvider";
import { useState } from "react";
import { type components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { allPages } from "../../shared/pages";
import { PageSkeleton, ErrorBanner, Badge } from "../../shared/Skeleton";
import { invalidateFinancial } from "../../shared/invalidations";
import { Plus, Pencil } from "lucide-react";
import { formatKrw, formatMonthKo, formatDateKo } from "../../shared/format";
import { INCOME_KIND_KO } from "./moneyLabels";
import { QuickIncomeSheet, EditExpectedIncomeSheet, EditActualIncomeSheet } from "./IncomeSheets";
import { BonusSheet } from "./BonusSheet";

export function IncomeAndBonusTab({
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

  const incomeSummary = useQuery({
    queryKey: ["income", "summary", month],
    queryFn: () =>
      apiCall(() => apiClient.GET("/api/v1/income/summary", { params: { query: { month } } })),
  });
  const expectedQuery = useQuery({
    queryKey: ["income", "expected"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/income-planning/expected", { params: { query: { cursor } } }),
        ),
      ),
  });

  const actualQuery = useQuery({
    queryKey: ["income", "actual", month],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/income", {
            params: { query: { cursor, month, limit: 100 } },
          }),
        ),
      ),
  });

  const bonusQuery = useQuery({
    queryKey: ["income", "bonuses"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/income-planning/bonuses", { params: { query: { cursor } } }),
        ),
      ),
  });

  if (
    incomeSummary.isLoading ||
    bonusQuery.isLoading ||
    expectedQuery.isLoading ||
    actualQuery.isLoading
  )
    return <PageSkeleton />;
  if (incomeSummary.isError || expectedQuery.isError || actualQuery.isError || bonusQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(
          incomeSummary.error ?? expectedQuery.error ?? actualQuery.error ?? bonusQuery.error,
        )}
        onRetry={() => {
          void incomeSummary.refetch();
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

  const summary = incomeSummary.data;
  const expected =
    ownerFilter === "all"
      ? summary?.expected
      : summary?.expected.members.find((row) => row.member_id === ownerFilter);
  const totals =
    ownerFilter === "all"
      ? summary?.totals
      : summary?.members.find(
          (row) => row.member_id === (ownerFilter === "joint" ? null : ownerFilter),
        )?.totals;
  const totalExpected =
    expected && expected.record_count > expected.unknown_count ? expected.known_amount_krw : null;
  const totalActual = totals?.record_count ? totals.earned_net_krw : null;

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
          {!!expected?.unknown_count && (
            <p className="text-xs text-[var(--text-muted)]">
              금액 미정 {expected.unknown_count}건 제외
            </p>
          )}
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
            {totalActual === null ? "기록 없음" : formatKrw(totalActual)}
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            {totals?.record_count ? (
              <>{`보험금 순수령 ${formatKrw(totals.insurance_net_krw)} · 총 순유입 ${formatKrw(totals.net_inflow_krw)}`}</>
            ) : null}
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
                  {(b.stock_grant_value_krw != null || b.payout_rate_percent != null) && (
                    <p className="text-xs text-[var(--text-muted)]">
                      {[
                        b.stock_grant_value_krw != null &&
                          "주식 " + formatKrw(b.stock_grant_value_krw),
                        b.payout_rate_percent != null && "지급률 " + b.payout_rate_percent + "%",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm font-bold text-[var(--text)] tabular-nums">
                    {b.net_cash_krw == null && b.gross_krw != null ? "세전 " : ""}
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
