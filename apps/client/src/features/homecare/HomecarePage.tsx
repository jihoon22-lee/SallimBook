import { useSearchParams } from "react-router";
import { SegmentedTabs } from "../../shared/Skeleton";
import { DueReplacementsTab } from "./DueReplacementsTab";
import { StockTab } from "./StockTab";
import { OrdersTab } from "./OrdersTab";
import { AppliancesTab } from "./AppliancesTab";

type HomecareTab = "due" | "stock" | "orders" | "appliances";

export function HomecarePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as HomecareTab | null;
  const tab: HomecareTab =
    rawTab && ["due", "stock", "orders", "appliances"].includes(rawTab) ? rawTab : "due";

  const handleTab = (next: HomecareTab) => {
    setSearchParams(next === "due" ? {} : { tab: next }, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">가전·소모품</h1>
        <p className="text-xs text-[var(--text-muted)]">
          오늘 교체할 필터·소모품부터 재고, 구매 계획, 가전 보증까지 한 화면에서 관리해요.
        </p>
      </div>

      <SegmentedTabs
        value={tab}
        onChange={handleTab}
        items={[
          { id: "due", label: "오늘 교체" },
          { id: "stock", label: "재고" },
          { id: "orders", label: "구매·주문" },
          { id: "appliances", label: "가전" },
        ]}
      />

      {tab === "due" && <DueReplacementsTab />}
      {tab === "stock" && <StockTab focusId={searchParams.get("focus")} />}
      {tab === "orders" && <OrdersTab />}
      {tab === "appliances" && <AppliancesTab focusId={searchParams.get("focus")} />}
    </div>
  );
}
