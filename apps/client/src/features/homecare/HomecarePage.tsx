import { useSearchParams } from "react-router";
import { useLinkTarget } from "../../shared/links";
import { PageHeader, Tabs } from "../../shared/ui";
import { AppliancesTab } from "./AppliancesTab";
import { DueReplacementsTab } from "./DueReplacementsTab";
import { OrdersTab } from "./OrdersTab";
import { StockTab } from "./StockTab";

const TABS = [
  { id: "due", label: "교체" },
  { id: "stock", label: "재고" },
  { id: "orders", label: "구매·주문" },
  { id: "appliances", label: "가전" },
] as const;
type HomecareTab = (typeof TABS)[number]["id"];

export function HomecarePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const target = useLinkTarget();
  const requested = searchParams.get("tab");
  const tab: HomecareTab = TABS.find((item) => item.id === requested)?.id ?? "due";
  const focusId = target?.id ?? null;

  return (
    <>
      <PageHeader title="가전·소모품" back="/more" />
      <Tabs
        label="가전·소모품 보기"
        value={tab}
        onChange={(next) => setSearchParams(next === "due" ? {} : { tab: next }, { replace: true })}
        items={[...TABS]}
      />
      <div className="pt-3.5">
        {tab === "due" && <DueReplacementsTab />}
        {tab === "stock" && <StockTab focusId={focusId} />}
        {tab === "orders" && <OrdersTab />}
        {tab === "appliances" && <AppliancesTab focusId={focusId} />}
      </div>
    </>
  );
}
