import { useQuery } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import {
  addDaysIso,
  currentMonthSeoul,
  formatDayKo,
  formatMonthShortKo,
  shiftMonth,
  todaySeoul,
} from "../../shared/format";
import { activeTerms } from "../../shared/household";
import { overviewOptions } from "../../shared/overviewQuery";
import type { Holding } from "../../shared/overviewQuery";
import { allPages } from "../../shared/pages";
import { accountsOptions, cardsOptions, expensePlansOptions } from "../../shared/queries";
import { ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { PageHeader, Row, Rows, Section } from "../../shared/ui";

type Schema = components["schemas"];
type Item = { key: string; name: string; detail: string; to: string };

/** Amounts from before last month or never written, and items registered twice under one name. */
function holdingsChecks(items: Holding[], current: string) {
  const lastMonth = shiftMonth(current, -1);
  const byName = new Map<string, Holding[]>();
  const updates: Item[] = [];
  for (const item of items) {
    const name = [
      item.kind,
      item.category,
      item.owner_member_id ?? "joint",
      item.name.normalize("NFKC").replaceAll(/\s+/g, "").toLowerCase(),
    ].join("|");
    const rows = byName.get(name) ?? [];
    rows.push(item);
    byName.set(name, rows);
    if (!item.included) continue;
    const missing = item.owned_amount_krw === null || !item.basis_month;
    if (missing || item.basis_month! < lastMonth) {
      updates.push({
        name: item.name,
        key: item.asset_id,
        detail: missing
          ? "적은 금액이 없어요."
          : `${formatMonthShortKo(item.basis_month!, current)}에 적은 금액이에요.`,
        to: `/assets?focus=${item.asset_id}`,
      });
    }
  }
  const similar: Item[] = [];
  for (const rows of byName.values()) {
    if (rows.length < 2) continue;
    const item = rows[0]!;
    similar.push({
      key: item.asset_id,
      name: item.name,
      detail: `종류와 명의까지 같은 항목이 ${rows.length}개 있어요.`,
      to: `/assets?focus=${item.asset_id}`,
    });
  }
  return { similar, updates };
}

function paymentChecks(
  cards: Schema["CardResponse"][],
  accounts: Schema["AccountResponse"][],
  plans: Schema["PlanResponse"][],
  today: string,
): Item[] {
  const activeAccounts = new Set(accounts.map((a) => a.id));
  const activeCards = new Set(cards.map((c) => c.id));
  const notices: Item[] = cards
    .filter((c) => c.settlement_account_status === "closed")
    .map((c) => ({
      key: c.id,
      name: c.alias || c.product_name,
      detail: "결제계좌를 더 이상 쓰지 않아요.",
      to: `/living?tab=cards&focus=${c.id}`,
    }));
  for (const plan of plans) {
    const now = activeTerms(plan.versions, today);
    for (const period of plan.versions) {
      if (period !== now && period.effective_from <= today) continue;
      const badAccount = period.account_id && !activeAccounts.has(period.account_id);
      const badCard = period.card_id && !activeCards.has(period.card_id);
      if (!badAccount && !badCard) continue;
      notices.push({
        key: period.id,
        name: period.title,
        detail: `${period === now ? "" : `${formatDayKo(period.effective_from, today)}부터 `}사용을 끝낸 ${badAccount ? "계좌" : "카드"}로 나가게 되어 있어요.`,
        to: `/living?tab=plans&focus=${plan.id}`,
      });
    }
  }
  return notices;
}

function orderChecks(rows: Schema["PurchasePlanItem"][]): Item[] {
  return rows
    .filter(
      (row) =>
        row.open_order_count > 1 &&
        row.planned_quantity + row.ordered_quantity > row.shortage_quantity,
    )
    .map((row) => ({
      key: row.consumable.id,
      name: row.consumable.name,
      detail: `진행 중인 주문 ${row.open_order_count}건, 모두 ${row.planned_quantity + row.ordered_quantity}${row.consumable.unit}. 90일 안에 모자란 수량은 ${row.shortage_quantity}${row.consumable.unit}예요.`,
      to: `/homecare?tab=orders&focus=${row.consumable.id}`,
    }));
}

export function DataReviewPage() {
  const today = todaySeoul();
  const month = currentMonthSeoul();
  const through = addDaysIso(today, 90);
  const overview = useQuery(overviewOptions(month));
  const accounts = useQuery(accountsOptions);
  const cards = useQuery(cardsOptions);
  const plans = useQuery(expensePlansOptions);
  const stock = useQuery({
    queryKey: ["homecare", "purchase-plan", through],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/homecare/purchase-plan", {
            params: { query: { cursor, through, limit: 100 } },
          }),
        ),
      ),
  });
  const failed = [overview, accounts, cards, plans, stock].filter((query) => query.isError);
  const ready = overview.data && accounts.data && cards.data && plans.data && stock.data;
  const holdings = holdingsChecks(overview.data?.holdings.items ?? [], month);
  const checks = ready
    ? [
        { label: "오래된 금액", items: holdings.updates },
        { label: "이름이 같은 자산·대출", items: holdings.similar },
        {
          label: "결제수단",
          items: paymentChecks(cards.data.items, accounts.data.items, plans.data.items, today),
        },
        { label: "수량이 겹칠 수 있는 주문", items: orderChecks(stock.data.items) },
      ]
    : [];
  const clear = checks.filter((check) => check.items.length === 0);

  return (
    <>
      <PageHeader title="데이터 점검" back="/more" />
      <div className="space-y-3.5 pt-1">
        {failed.length > 0 && (
          <ErrorBanner
            message={errorMessageKo(failed[0]!.error)}
            onRetry={() => failed.forEach((query) => void query.refetch())}
          />
        )}
        {!ready && failed.length === 0 && <ListSkeleton />}
        {checks
          .filter((check) => check.items.length > 0)
          .map((check) => (
            <Section
              key={check.label}
              title={check.label}
              aside={
                <span className="text-xs text-[var(--text-muted)]">{check.items.length}건</span>
              }
            >
              <Rows>
                {check.items.map((item) => (
                  <Row key={item.key} title={item.name} sub={item.detail} to={item.to} chevron />
                ))}
              </Rows>
            </Section>
          ))}
        {ready && (
          <Section title={clear.length === checks.length ? "확인할 기록이 없어요" : "그 밖의 확인"}>
            <Rows>
              {clear.map((check) => (
                <Row
                  key={check.label}
                  title={check.label}
                  end={<span className="text-xs text-[var(--text-muted)]">이상 없음</span>}
                />
              ))}
              <Row
                title="덜 받은 보험금"
                sub="청구했지만 다 받지 못했거나 돌려준 사건"
                to="/insurance?tab=cases&review=1"
                chevron
              />
            </Rows>
          </Section>
        )}
      </div>
    </>
  );
}
