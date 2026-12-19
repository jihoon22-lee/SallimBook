import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { activeTerms } from "../../shared/household";
import { addDaysIso, currentMonthSeoul, todaySeoul } from "../../shared/format";
import { allPages } from "../../shared/pages";
import { ErrorBanner, PageSkeleton } from "../../shared/Skeleton";

type Schema = components["schemas"];
type Item = { key: string; name: string; detail: string; to: string };

function holdingsChecks(items: Schema["OverviewHolding"][]) {
  const byName = new Map<string, Schema["OverviewHolding"][]>();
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
    if (item.included && (item.stale || item.owned_amount_krw === null)) {
      updates.push({
        name: item.name,
        key: item.asset_id,
        detail:
          item.owned_amount_krw === null
            ? "현재까지 입력한 금액 없음"
            : "마지막 입력 " + item.basis_month,
        to: "/assets?tab=monthly",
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
      detail: `같은 분류와 명의로 이름이 같은 항목 ${rows.length}건`,
      to: "/assets?focus=" + (item.account_id ?? item.asset_id),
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
      detail: "결제계좌가 종료된 카드",
      to: "/living?tab=cards&focus=" + c.id,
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
        detail:
          (period === now ? "현재" : period.effective_from + "부터") +
          " · 사용 중인 " +
          (badAccount ? "계좌" : "카드") +
          " 목록에서 결제수단을 확인할 수 없어요.",
        to: "/living?tab=plans&focus=" + plan.id,
      });
    }
  }
  return notices;
}

function ReviewList({ label, items }: { label: string; items: Item[] }) {
  return (
    <section className="sb-card space-y-3 p-4">
      <h2 className="font-bold">
        {label} ({items.length}건)
      </h2>
      {!items.length ? (
        <p className="text-sm text-[var(--text-muted)]">확인할 항목이 없어요.</p>
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {items.map((item) => (
            <li key={item.key}>
              <Link className="flex items-center justify-between gap-3 py-3 text-sm" to={item.to}>
                <span className="min-w-0 break-all">
                  {item.name}
                  <small className="block text-[var(--text-muted)]">{item.detail}</small>
                </span>
                <span className="shrink-0 text-xs font-semibold text-[var(--accent-text)]">
                  확인하기
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function DataReviewPage() {
  const today = todaySeoul();
  const month = currentMonthSeoul();
  const through = addDaysIso(today, 90);
  // Only mount these existing household queries when a member opens the review.
  const overview = useQuery({
    queryKey: ["overview", month],
    queryFn: () =>
      apiCall(() => apiClient.GET("/api/v1/household-overview", { params: { query: { month } } })),
  });
  const accounts = useQuery({
    queryKey: ["accounts"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/accounts", {
            params: { query: { cursor, status: "active", limit: 200 } },
          }),
        ),
      ),
  });
  const cards = useQuery({
    queryKey: ["cards"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/cards", {
            params: { query: { cursor, status: "active", limit: 100 } },
          }),
        ),
      ),
  });
  const plans = useQuery({
    queryKey: ["expense-plans"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/expense-plans", { params: { query: { cursor, limit: 200 } } }),
        ),
      ),
  });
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
  const queries = [overview, accounts, cards, plans, stock];
  const retry = () =>
    queries.forEach((query) => {
      void query.refetch();
    });
  const failed = queries.find((query) => query.isError);
  if (failed) return <ErrorBanner message={errorMessageKo(failed.error)} onRetry={retry} />;
  if (queries.some((q) => q.isPaused && !q.data))
    return <p>저장된 자료가 부족해요. 연결 후 다시 확인해 주세요.</p>;
  if (!overview.data || !accounts.data || !plans.data || !cards.data || !stock.data)
    return <PageSkeleton />;
  const { similar, updates } = holdingsChecks(overview.data.holdings.items);
  const payments = paymentChecks(cards.data.items, accounts.data.items, plans.data.items, today);
  const orders = stock.data.items
    .filter(
      (row) =>
        row.open_order_count > 1 &&
        row.planned_quantity + row.ordered_quantity > row.shortage_quantity,
    )
    .map((row) => ({
      key: row.consumable.id,
      name: row.consumable.name,
      to: "/homecare?tab=orders",
      detail: `진행 중인 주문 ${row.open_order_count}건 · 예정·주문 수량 ${row.planned_quantity + row.ordered_quantity}${row.consumable.unit} · 90일 내 부족 수량 ${row.shortage_quantity}${row.consumable.unit}`,
    }));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">가계 데이터 점검</h1>
        <button
          type="button"
          className="sb-btn-secondary text-xs"
          disabled={queries.some((q) => q.isFetching || q.isPaused)}
          onClick={retry}
        >
          다시 확인
        </button>
      </div>
      <p className="text-sm text-[var(--text-muted)]">
        {today} 기준으로 중복 가능성과 확인할 기록을 모았어요. 각 항목에서 직접 수정할 수 있어요.
      </p>
      <div className="grid items-start gap-3 md:grid-cols-2">
        <ReviewList label="금액 업데이트" items={updates} />
        <ReviewList label="이름이 같은 자산·부채" items={similar} />
        <ReviewList label="결제수단 확인" items={payments} />
        <ReviewList label="수량이 겹칠 수 있는 주문" items={orders} />
      </div>
      <Link className="sb-btn-secondary" to="/insurance?tab=cases&review=1">
        보험 미정산·반환 확인
      </Link>
    </div>
  );
}
