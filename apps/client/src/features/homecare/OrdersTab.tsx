import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDayKo, formatKrw, todaySeoul } from "../../shared/format";
import { useLinkedItem, type LinkTarget } from "../../shared/links";
import { EmptyState, ErrorBanner, ListSkeleton, MissingParts } from "../../shared/Skeleton";
import { Row, Rows, Section, SectionColumns, Status } from "../../shared/ui";
import { homecareErrorKo, usePlanOrder, useReceiveOrder } from "./actions";
import { counted, quantityToBuy, type Adding, type Order, type PurchaseNeed } from "./homecare";
import { OrderSheet } from "./OrderSheets";
import { orderOptions, ordersOptions, PLAN_DAYS, purchasePlanOptions } from "./queries";

/** What to buy before it runs out, and what is on its way. */
export function OrdersTab({
  target,
  added,
  onAdd,
}: {
  /** A purchase, or a consumable with something to buy or on its way. */
  target: LinkTarget | null;
  /** Purchase just added: its row is highlighted. */
  added: string | null;
  onAdd: (next: Adding) => void;
}) {
  const qc = useQueryClient();
  const today = todaySeoul();
  const orders = useQuery(ordersOptions);
  const plan = useQuery(purchasePlanOptions(today));
  const buy = usePlanOrder();
  const [openId, setOpenId] = useState<string | null>(null);
  const [pointed, setPointed] = useState<string | null>(null);

  const underWay = orders.data?.items;
  const needs = plan.data?.items;
  useLinkedItem(target, [orders, plan], {
    find: (id) => {
      if (underWay?.some((order) => order.id === id)) return () => setOpenId(id);
      const named =
        underWay?.some((order) => order.consumable_id === id) ||
        needs?.some((need) => need.consumable.id === id);
      return named ? () => setPointed(id) : undefined;
    },
    // A finished purchase is no longer listed.
    lookUp: async (id) => {
      await qc.fetchQuery(orderOptions(id));
      return () => setOpenId(id);
    },
    open: (show) => show(),
  });

  if (!underWay) {
    return orders.isError ? (
      <ErrorBanner message={homecareErrorKo(orders.error)} onRetry={() => void orders.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const toBuy = (needs ?? [])
    .filter((need) => quantityToBuy(need) > 0)
    .sort((a, b) => a.consumable.name.localeCompare(b.consumable.name, "ko"));
  const coming = [...underWay].sort((a, b) =>
    a.consumable_name.localeCompare(b.consumable_name, "ko"),
  );

  const nothing = toBuy.length === 0 && coming.length === 0;

  return (
    <div className="space-y-3.5">
      {plan.isError && !needs ? (
        <ErrorBanner
          message="사야 할 것을 불러오지 못했어요."
          onRetry={() => void plan.refetch()}
        />
      ) : (
        !needs && (nothing ? <ListSkeleton /> : <MissingParts queries={[plan]} />)
      )}
      {nothing ? (
        needs && (
          <EmptyState
            title="지금은 살 것이 없어요"
            description={`${PLAN_DAYS}일 안에 바꿀 소모품이 모자라면 여기에 보여 드려요.`}
            action={
              <button
                type="button"
                className="sb-btn-primary"
                onClick={() => onAdd({ kind: "order" })}
              >
                구매 추가
              </button>
            }
          />
        )
      ) : (
        <SectionColumns>
          {toBuy.length > 0 && (
            <Section title="사야 할 것">
              <Rows label="사야 할 것">
                {toBuy.map((need) => (
                  <NeedRow
                    key={need.consumable.id}
                    need={need}
                    buy={buy}
                    focused={need.consumable.id === pointed}
                  />
                ))}
              </Rows>
            </Section>
          )}
          {coming.length > 0 && (
            <Section title="사는 중">
              <Rows label="사는 중">
                {coming.map((order) => (
                  <OrderRow
                    key={order.id}
                    order={order}
                    today={today}
                    focused={order.id === added || order.consumable_id === pointed}
                    onOpen={() => setOpenId(order.id)}
                  />
                ))}
              </Rows>
            </Section>
          )}
        </SectionColumns>
      )}

      {openId && (
        <OrderSheet
          key={openId}
          orderId={openId}
          order={underWay.find((order) => order.id === openId)}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  );
}

function NeedRow({
  need,
  buy,
  focused,
}: {
  need: PurchaseNeed;
  /** Shared by all rows: the next one can be added once this one is saved. */
  buy: ReturnType<typeof usePlanOrder>;
  focused: boolean;
}) {
  const { consumable } = need;
  const quantity = quantityToBuy(need);
  const amount = counted(quantity, consumable.unit);
  return (
    <Row
      title={consumable.name}
      to={`/homecare?tab=stock&focus=${consumable.id}`}
      sub={[
        need.demand_quantity > 0 &&
          `${PLAN_DAYS}일 안에 ${counted(need.demand_quantity, consumable.unit)} 필요`,
        consumable.stock_quantity === 0 ? (
          <Status tone="warning">재고 없음</Status>
        ) : (
          `재고 ${counted(consumable.stock_quantity, consumable.unit)}`
        ),
      ]}
      focused={focused}
      end={
        <button
          type="button"
          className="sb-btn-secondary sb-above shrink-0"
          aria-label={`${consumable.name} ${amount} 살 목록에 담기`}
          disabled={buy.disabled}
          onClick={() =>
            buy.mutate({
              order: { consumableId: consumable.id, quantity },
              name: consumable.name,
              unit: consumable.unit,
            })
          }
        >
          {amount} 담기
        </button>
      }
    />
  );
}

function OrderRow({
  order,
  today,
  focused,
  onOpen,
}: {
  order: Order;
  today: string;
  focused: boolean;
  onOpen: () => void;
}) {
  const receive = useReceiveOrder();
  return (
    <Row
      title={order.consumable_name}
      sub={[
        counted(order.quantity, order.unit),
        order.ordered_on ? `${formatDayKo(order.ordered_on, today)} 주문` : "살 예정",
        order.unit_cost_krw && `한 개 ${formatKrw(order.unit_cost_krw)}`,
      ]}
      focused={focused}
      onOpen={onOpen}
      end={
        <button
          type="button"
          className="sb-btn-secondary sb-above shrink-0"
          aria-label={`${order.consumable_name} 받았어요`}
          disabled={receive.disabled}
          onClick={() => receive.mutate(order)}
        >
          받았어요
        </button>
      }
    />
  );
}
