import { useSearchParams } from "react-router";
import { useState } from "react";
import {
  type OwnerFilterValue,
  useHouseholdPeople,
  OwnerFilterBar,
} from "../../shared/OwnerFilterBar";
import { useAuth } from "../auth/AuthProvider";
import { SegmentedTabs } from "../../shared/Skeleton";
import { CasesTab } from "./CasesTab";
import { PoliciesTab } from "./PoliciesTab";
import { PayoutsTab } from "./PayoutsTab";

export function InsurancePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as InsTab | null;
  const tab: InsTab =
    rawTab && ["cases", "policies", "payouts"].includes(rawTab) ? rawTab : "cases";
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();

  const handleTab = (next: InsTab) => {
    setSearchParams(next === "cases" ? {} : { tab: next }, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">보험·의료비</h1>
        <p className="text-xs text-[var(--text-muted)]">
          사건 안에서 진료·약국·영수증·청구·보험금 수령까지 한 번에 정리해요.
        </p>
      </div>

      <SegmentedTabs
        value={tab}
        onChange={handleTab}
        items={[
          { id: "cases", label: "사건·청구" },
          { id: "policies", label: "내 보험 계약" },
          { id: "payouts", label: "수령 내역" },
        ]}
      />

      {tab !== "payouts" && (
        <OwnerFilterBar
          people={people}
          value={ownerFilter}
          onChange={setOwnerFilter}
          currentMemberId={member?.member_id}
          includeJoint={false}
        />
      )}

      {tab === "cases" && <CasesTab ownerFilter={ownerFilter} />}
      {tab === "policies" && (
        <PoliciesTab ownerFilter={ownerFilter} focusId={searchParams.get("focus")} />
      )}
      {tab === "payouts" && <PayoutsTab />}
    </div>
  );
}

type InsTab = "cases" | "policies" | "payouts";
