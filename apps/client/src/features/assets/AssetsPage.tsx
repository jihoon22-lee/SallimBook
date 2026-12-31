import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { BottomSheet } from "../../shared/BottomSheet";
import { currentMonthSeoul } from "../../shared/format";
import { invalidateFinancial } from "../../shared/invalidations";
import { useLinkTarget } from "../../shared/links";
import { useMonth } from "../../shared/MonthContext";
import { overviewOptions } from "../../shared/overviewQuery";
import {
  OwnerFilter,
  ownerMatches,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { HeaderAction, MonthStepper, PageHeader, Row, Rows, Tabs } from "../../shared/ui";
import { useAuth } from "../auth/AuthProvider";
import { CreateAccountSheet } from "./AccountSheets";
import { CreateAssetSheet } from "./AssetSheets";
import { holdingsNote } from "./holdings";
import { HoldingsSection } from "./HoldingsSection";
import { LiveComparisonSection } from "./LiveComparisonSection";
import { MonthlyBatchSection } from "./MonthlyBatchSection";

const TABS = [
  { id: "holdings", label: "보유 목록" },
  { id: "monthly", label: "월말 금액" },
  { id: "compare", label: "월간 비교" },
] as const;
type AssetsTab = (typeof TABS)[number]["id"];

export function AssetsPage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const target = useLinkTarget();
  const requested = searchParams.get("tab");
  const tab: AssetsTab = TABS.find((item) => item.id === requested)?.id ?? "holdings";
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const [adding, setAdding] = useState<"choose" | "account" | "asset" | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const { member } = useAuth();
  const { month } = useMonth();
  const { data: people } = useHouseholdPeople();
  const showEveryone = useCallback(() => setOwnerFilter("all"), []);

  const openTab = (next: AssetsTab) =>
    setSearchParams(next === "holdings" ? {} : { tab: next }, { replace: true });
  const onCreated = (assetId: string) => {
    setAdding(null);
    setOwnerFilter("all");
    setAdded(assetId);
    openTab("holdings");
    void invalidateFinancial(qc, [["accounts"], ["assets"], ["asset-month"]]);
  };

  return (
    <>
      <PageHeader
        title="자산"
        actions={
          <HeaderAction label="계좌나 자산 추가" onClick={() => setAdding("choose")}>
            <Plus className="h-5 w-5" />
            추가
          </HeaderAction>
        }
      />
      <Tabs label="자산 보기" value={tab} onChange={openTab} items={[...TABS]} />
      <OwnerFilter
        people={people}
        value={ownerFilter}
        onChange={setOwnerFilter}
        currentMemberId={member?.member_id}
        aside={
          tab === "holdings" ? (
            <HoldingsNote ownerFilter={ownerFilter} />
          ) : tab === "monthly" ? (
            <MonthStepper />
          ) : undefined
        }
      />

      {tab === "holdings" && (
        <HoldingsSection
          ownerFilter={ownerFilter}
          onShowEveryone={showEveryone}
          onAdd={() => setAdding("choose")}
          target={target}
          added={added}
        />
      )}
      {tab === "monthly" && (
        <MonthlyBatchSection key={month} month={month} ownerFilter={ownerFilter} />
      )}
      {tab === "compare" && <LiveComparisonSection ownerFilter={ownerFilter} />}

      <BottomSheet
        open={adding === "choose"}
        onClose={() => setAdding(null)}
        title="무엇을 추가할까요?"
      >
        <Rows>
          <Row
            title="계좌"
            sub="은행, 증권, 개인연금, IRP"
            onOpen={() => setAdding("account")}
            chevron
          />
          <Row
            title="부동산, 보증금, 대출"
            sub="그 밖에 따로 적어 둘 자산도 여기에 넣어요"
            onOpen={() => setAdding("asset")}
            chevron
          />
        </Rows>
      </BottomSheet>
      <CreateAccountSheet
        open={adding === "account"}
        onClose={() => setAdding(null)}
        onCreated={onCreated}
      />
      <CreateAssetSheet
        open={adding === "asset"}
        onClose={() => setAdding(null)}
        onCreated={onCreated}
      />
    </>
  );
}

function HoldingsNote({ ownerFilter }: { ownerFilter: OwnerFilterValue }) {
  const month = currentMonthSeoul();
  const { data } = useQuery(overviewOptions(month));
  const items = (data?.holdings.items ?? []).filter((item) =>
    ownerMatches(ownerFilter, item.owner_member_id, item.ownership_kind),
  );
  return items.length > 0 ? <>{holdingsNote(items, month)}</> : null;
}
