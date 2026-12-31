import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import { Plus } from "lucide-react";
import { useLinkTarget, type LinkTarget } from "../../shared/links";
import { useToast } from "../../shared/ToastProvider";
import { HeaderAction, PageHeader, Tabs } from "../../shared/ui";
import { AddApplianceSheet } from "./ApplianceSheets";
import { AppliancesTab } from "./AppliancesTab";
import { AddConsumableSheet } from "./ConsumableSheets";
import { DueReplacementsTab } from "./DueReplacementsTab";
import type { Adding } from "./homecare";
import { AddLinkSheet } from "./LinkSheets";
import { AddOrderSheet } from "./OrderSheets";
import { OrdersTab } from "./OrdersTab";
import { StockTab } from "./StockTab";

const TABS = [
  { id: "due", label: "교체" },
  { id: "stock", label: "재고" },
  { id: "orders", label: "구매" },
  { id: "appliances", label: "가전" },
] as const;
type HomecareTab = (typeof TABS)[number]["id"];

/** What the header's 추가 adds on each tab. */
const ADD: Record<HomecareTab, { label: string; opens: Adding }> = {
  due: { label: "교체 주기 추가", opens: { kind: "link" } },
  stock: { label: "소모품 추가", opens: { kind: "consumable" } },
  orders: { label: "구매 추가", opens: { kind: "order" } },
  appliances: { label: "가전 추가", opens: { kind: "appliance" } },
};

export function HomecarePage() {
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const linked = useLinkTarget();
  const requested = searchParams.get("tab");
  const tab: HomecareTab = TABS.find((item) => item.id === requested)?.id ?? "due";
  const [adding, setAdding] = useState<Adding | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  // A link opens its item once; coming back to the tab later does not open it again.
  const [followed, setFollowed] = useState<LinkTarget | null>(null);
  const target = linked === followed ? null : linked;
  const onFollowed = useCallback(() => setFollowed(linked), [linked]);

  const openTab = (next: HomecareTab) => {
    onFollowed();
    setAdded(null);
    setSearchParams(next === "due" ? {} : { tab: next }, { replace: true });
  };
  const close = () => setAdding(null);
  /** Shows what was just saved where it now belongs. */
  const showAdded = (where: HomecareTab, id: string) => {
    close();
    openTab(where);
    setAdded(id);
  };
  const tabProps = { target, onFollowed, added, onAdd: setAdding };

  return (
    <>
      <PageHeader
        title="가전·소모품"
        back="/more"
        actions={
          <HeaderAction label={ADD[tab].label} onClick={() => setAdding(ADD[tab].opens)}>
            <Plus className="h-5 w-5" />
            추가
          </HeaderAction>
        }
      />
      <Tabs label="가전·소모품 보기" value={tab} onChange={openTab} items={[...TABS]} />
      <div className="pt-3.5">
        {tab === "due" && <DueReplacementsTab {...tabProps} />}
        {tab === "stock" && <StockTab {...tabProps} onAdded={setAdded} />}
        {tab === "orders" && <OrdersTab {...tabProps} />}
        {tab === "appliances" && <AppliancesTab {...tabProps} onAdded={setAdded} />}
      </div>

      {adding?.kind === "link" && (
        <AddLinkSheet
          applianceId={adding.applianceId}
          consumableId={adding.consumableId}
          onClose={close}
          onSaved={(id) => showAdded("due", id)}
        />
      )}
      {adding?.kind === "consumable" && (
        <AddConsumableSheet onClose={close} onSaved={(id) => showAdded("stock", id)} />
      )}
      {adding?.kind === "order" && (
        <AddOrderSheet
          consumableId={adding.consumableId}
          onClose={close}
          onSaved={(id) => showAdded("orders", id)}
        />
      )}
      {adding?.kind === "appliance" && (
        <AddApplianceSheet
          onClose={close}
          onSaved={({ id, name }) => {
            showAdded("appliances", id);
            toast({
              message: `${name} 추가했어요.`,
              actionLabel: "소모품 연결",
              onAction: () => setAdding({ kind: "link", applianceId: id }),
            });
          }}
        />
      )}
    </>
  );
}
