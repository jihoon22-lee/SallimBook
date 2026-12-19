import { useSearchParams } from "react-router";
import { useState } from "react";
import {
  type OwnerFilterValue,
  useHouseholdPeople,
  OwnerFilterBar,
} from "../../shared/OwnerFilterBar";
import { useAuth } from "../auth/AuthProvider";
import { useMonth } from "../../shared/MonthContext";
import { SegmentedTabs } from "../../shared/Skeleton";
import { HoldingsSection } from "./HoldingsSection";
import { MonthlyBatchSection } from "./MonthlyBatchSection";
import { LiveComparisonSection } from "./LiveComparisonSection";

export function AssetsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as AssetsTab | null;
  const focusId = searchParams.get("focus");
  const tab: AssetsTab =
    rawTab && ["holdings", "monthly", "compare"].includes(rawTab) ? rawTab : "holdings";
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const { member } = useAuth();
  const { month } = useMonth();
  const { data: people } = useHouseholdPeople();

  const handleTabChange = (next: AssetsTab) => {
    setSearchParams(next === "holdings" ? {} : { tab: next }, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">자산·계좌</h1>
          <p className="text-xs text-[var(--text-muted)]">
            계좌·부동산·대출을 한곳에서 관리하고 월말 잔액을 빠르게 업데이트해요.
          </p>
        </div>
      </div>

      <SegmentedTabs
        value={tab}
        onChange={handleTabChange}
        items={[
          { id: "holdings", label: "보유 목록" },
          { id: "monthly", label: "월말 업데이트" },
          { id: "compare", label: "월간 비교" },
        ]}
      />

      <OwnerFilterBar
        people={people}
        value={ownerFilter}
        onChange={setOwnerFilter}
        currentMemberId={member?.member_id}
      />

      {tab === "holdings" && <HoldingsSection ownerFilter={ownerFilter} focusId={focusId} />}
      {tab === "monthly" && (
        <MonthlyBatchSection key={month} month={month} ownerFilter={ownerFilter} />
      )}
      {tab === "compare" && <LiveComparisonSection month={month} ownerFilter={ownerFilter} />}
    </div>
  );
}

type AssetsTab = "holdings" | "monthly" | "compare";
