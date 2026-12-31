import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import {
  currentMonthSeoul,
  formatDayKo,
  formatKrw,
  formatKrwPlain,
  formatMonthShortKo,
  parseKrwBigInt,
  todaySeoul,
} from "../../shared/format";
import { invalidateFinancial } from "../../shared/invalidations";
import type { LinkTarget } from "../../shared/links";
import {
  ownerMatches,
  personLabel,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { allPages } from "../../shared/pages";
import { ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { Amount, Row, Rows, Section, SectionColumns, Status } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { useAuth } from "../auth/AuthProvider";
import { BonusSheet, type Bonus } from "./BonusSheet";
import {
  EditExpectedIncomeSheet,
  EditIncomeSheet,
  ReceiveSheet,
  voidIncome,
  type ExpectedIncome,
  type Income,
} from "./IncomeSheets";
import { AWARD_KO, INCOME_KIND_KO } from "./moneyLabels";

/** What came in this month beside what was expected, and the awards of the year. */
export function IncomeAndBonusTab({
  month,
  ownerFilter,
  onShowEveryone,
  target,
  added,
  onAddExpected,
}: {
  month: string;
  ownerFilter: OwnerFilterValue;
  onShowEveryone: () => void;
  /** Income, expected income or award a link points at: its row is highlighted. */
  target: LinkTarget | null;
  /** Item just added: its row is highlighted. */
  added: string | null;
  onAddExpected: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [editing, setEditing] = useState<
    | { kind: "income"; item: Income }
    | { kind: "expected"; item: ExpectedIncome }
    | { kind: "bonus"; item: Bonus }
    | null
  >(null);
  const [asking, setAsking] = useState<ExpectedIncome | null>(null);

  const summaryQuery = useQuery({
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
  const receivedQuery = useQuery({
    queryKey: ["income", "actual", month],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/income", { params: { query: { cursor, month, limit: 100 } } }),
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

  const refresh = () => invalidateFinancial(qc, [["income"]]);
  const receive = useWriteMutation({
    mutationFn: ({ item, amount }: { item: ExpectedIncome; amount?: string }) =>
      apiCall(() =>
        apiClient.POST("/api/v1/income-planning/expected/{record_id}/receive", {
          params: {
            path: { record_id: item.id },
            header: { "Idempotency-Key": newIdempotencyKey() },
          },
          body: {
            period_month: month,
            occurred_on: month === currentMonthSeoul() ? todaySeoul() : null,
            ...(amount ? { amount_krw: amount } : {}),
          },
        }),
      ),
    onSuccess: async (record, { item }) => {
      setAsking(null);
      await refresh();
      toast({
        message: `${item.label} ${formatKrw(record.amount_krw)}을 받은 수입에 적었어요.`,
        actionLabel: "되돌리기",
        onAction: async () => {
          try {
            await voidIncome(record);
            await refresh();
          } catch (err) {
            toast({ message: errorMessageKo(err), tone: "error" });
          }
        },
      });
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const queries = [summaryQuery, expectedQuery, receivedQuery, bonusQuery];
  const summary = summaryQuery.data;
  const expected = expectedQuery.data?.items.filter((item) => item.active);
  const received = receivedQuery.data?.items.filter((item) => item.state === "active");
  const bonuses = bonusQuery.data?.items.filter((item) => item.active);

  const focusId = target?.id ?? added;
  const handled = useRef<LinkTarget | null>(null);
  useEffect(() => {
    if (!target || !expected || !received || !bonuses || handled.current === target) return;
    handled.current = target;
    const item = [...expected, ...received, ...bonuses].find((row) => row.id === target.id);
    if (item && !ownerMatches(ownerFilter, item.member_id, "individual")) onShowEveryone();
  }, [target, expected, received, bonuses, ownerFilter, onShowEveryone]);

  if (!summary || !expected || !received || !bonuses) {
    const failed = queries.find((query) => query.isError);
    return failed ? (
      <ErrorBanner
        message={errorMessageKo(failed.error)}
        onRetry={() => queries.forEach((query) => void query.refetch())}
      />
    ) : (
      <ListSkeleton />
    );
  }

  const mine = <T extends { member_id: string | null }>(rows: T[]) =>
    rows.filter((row) => ownerMatches(ownerFilter, row.member_id, "individual"));
  const current = currentMonthSeoul();
  const monthKo = formatMonthShortKo(month, current);
  const totals =
    ownerFilter === "all"
      ? summary.totals
      : summary.members.find(
          (row) => row.member_id === (ownerFilter === "joint" ? null : ownerFilter),
        )?.totals;
  const planned =
    ownerFilter === "all"
      ? summary.expected
      : summary.expected.members.find((row) => row.member_id === ownerFilter);
  const receipts = new Map(summary.expected_receipts.map((r) => [r.expected_income_id, r]));
  const bonusOf = new Map(bonuses.map((bonus) => [bonus.cash_record_id, bonus]));
  const expectedRows = mine(expected);
  const receivedRows = mine(received);
  const bonusRows = mine(bonuses).sort(
    (a, b) =>
      Number(a.received) - Number(b.received) ||
      (b.payment_month ?? "9999").localeCompare(a.payment_month ?? "9999") ||
      b.performance_year - a.performance_year,
  );

  return (
    <div className="space-y-3.5">
      <Section title={`${monthKo}에 받은 수입`} className="pb-4">
        <p className="mt-1 text-2xl font-bold tracking-tight tabular-nums">
          {totals?.record_count ? formatKrw(totals.earned_net_krw) : "아직 없어요"}
        </p>
        <div className="text-xs text-[var(--text-muted)] tabular-nums">
          {planned && planned.record_count > planned.unknown_count && (
            <p>
              예상 {formatKrw(planned.known_amount_krw)}
              {planned.unknown_count > 0 && `, 금액을 정하지 않은 ${planned.unknown_count}건 빼고`}
            </p>
          )}
          {totals && parseKrwBigInt(totals.insurance_net_krw) !== 0n && (
            <p>보험금 {formatKrw(totals.insurance_net_krw)}은 따로 셌어요</p>
          )}
        </div>
      </Section>

      <SectionColumns>
        <Section title="들어올 수입">
          {expectedRows.length === 0 ? (
            <div className="pt-1 pb-3">
              <p className="mb-3 text-[var(--text-muted)]">
                다달이 들어오는 월급을 적어 두면 받은 날 한 번에 기록할 수 있어요.
              </p>
              <button type="button" className="sb-btn-secondary" onClick={onAddExpected}>
                들어올 수입 추가
              </button>
            </div>
          ) : (
            <Rows label="들어올 수입">
              {expectedRows.map((item) => {
                const receipt = receipts.get(item.id);
                return (
                  <Row
                    key={item.id}
                    title={item.label}
                    sub={[
                      personLabel(people, item.member_id, "individual"),
                      receipt?.occurred_on && `${formatDayKo(receipt.occurred_on)}에 받음`,
                    ]}
                    amount={<Amount krw={item.amount_krw} empty="금액 미정" />}
                    amountSub={
                      receipt && receipt.amount_krw !== item.amount_krw
                        ? `받은 금액 ${formatKrwPlain(receipt.amount_krw)}`
                        : undefined
                    }
                    focused={item.id === focusId}
                    onOpen={() => setEditing({ kind: "expected", item })}
                    openLabel={`${item.label} 수정`}
                    end={
                      receipt ? (
                        <Status tone="positive">받음</Status>
                      ) : (
                        month <= current && (
                          <button
                            type="button"
                            aria-label={`${item.label} 받았어요`}
                            disabled={receive.disabled}
                            onClick={() =>
                              item.amount_krw === null ? setAsking(item) : receive.mutate({ item })
                            }
                            className="sb-btn-secondary sb-above"
                          >
                            받았어요
                          </button>
                        )
                      )
                    }
                  />
                );
              })}
            </Rows>
          )}
        </Section>

        <Section title="받은 수입">
          {receivedRows.length === 0 ? (
            <p className="pt-1 pb-3 text-[var(--text-muted)]">
              {monthKo}에 받은 수입이 아직 없어요.
            </p>
          ) : (
            <Rows label="받은 수입">
              {receivedRows.map((item) => {
                const bonus = bonusOf.get(item.id);
                const insurance = item.kind.startsWith("insurance_");
                const name = INCOME_KIND_KO[item.kind] ?? "수입";
                return (
                  <Row
                    key={item.id}
                    title={item.note || name}
                    sub={[
                      item.note && item.note !== name && name,
                      item.member_id && personLabel(people, item.member_id, "individual"),
                      item.occurred_on && formatDayKo(item.occurred_on),
                    ]}
                    amount={
                      <Amount krw={item.flow === "out" ? `-${item.amount_krw}` : item.amount_krw} />
                    }
                    focused={item.id === focusId}
                    {...(insurance
                      ? { to: `/insurance?tab=payouts&focus=${item.id}` }
                      : bonus
                        ? { onOpen: () => setEditing({ kind: "bonus", item: bonus }) }
                        : item.editable
                          ? { onOpen: () => setEditing({ kind: "income", item }) }
                          : {})}
                  />
                );
              })}
            </Rows>
          )}
        </Section>

        {bonusRows.length > 0 && (
          <Section title="상여·성과급">
            <Rows label="상여·성과급">
              {bonusRows.map((bonus) => (
                <Row
                  key={bonus.id}
                  title={`${bonus.performance_year}년 ${AWARD_KO[bonus.award_kind] ?? ""}`}
                  sub={[
                    personLabel(people, bonus.member_id, "individual"),
                    bonus.payment_month &&
                      `${formatMonthShortKo(bonus.payment_month, current)}${bonus.received ? "에 받음" : " 예정"}`,
                    bonus.stock_grant_value_krw !== null &&
                      `주식 ${formatKrw(bonus.stock_grant_value_krw)}`,
                    bonus.payout_rate_percent !== null && `지급률 ${bonus.payout_rate_percent}%`,
                  ]}
                  amount={<Amount krw={bonus.net_cash_krw ?? bonus.gross_krw} empty="금액 미정" />}
                  amountSub={
                    bonus.net_cash_krw === null && bonus.gross_krw !== null ? "세전" : undefined
                  }
                  focused={bonus.id === focusId}
                  onOpen={() => setEditing({ kind: "bonus", item: bonus })}
                />
              ))}
            </Rows>
          </Section>
        )}
      </SectionColumns>

      {asking && (
        <ReceiveSheet
          item={asking}
          month={month}
          onClose={() => setAsking(null)}
          onReceive={(amount) => receive.mutate({ item: asking, amount })}
          pending={receive.isPending}
          disabled={receive.disabled}
        />
      )}
      {editing?.kind === "income" && (
        <EditIncomeSheet
          item={editing.item}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
      {editing?.kind === "expected" && (
        <EditExpectedIncomeSheet
          item={editing.item}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
      {editing?.kind === "bonus" && (
        <BonusSheet
          bonus={editing.item}
          defaultMemberId={member?.member_id ?? ""}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
    </div>
  );
}
