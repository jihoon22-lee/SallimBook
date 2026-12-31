import { useState } from "react";
import { useSearchParams } from "react-router";
import { useLinkTarget } from "../../shared/links";
import {
  OwnerFilter,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { PageHeader, Tabs } from "../../shared/ui";
import { useAuth } from "../auth/AuthProvider";
import { CasesTab } from "./CasesTab";
import { PayoutsTab } from "./PayoutsTab";
import { PoliciesTab } from "./PoliciesTab";

const TABS = [
  { id: "cases", label: "사건·청구" },
  { id: "policies", label: "보험 계약" },
  { id: "payouts", label: "받은 보험금" },
] as const;
type InsTab = (typeof TABS)[number]["id"];

export function InsurancePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const target = useLinkTarget();
  const requested = searchParams.get("tab");
  const tab: InsTab = TABS.find((item) => item.id === requested)?.id ?? "cases";
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();

  return (
    <>
      <PageHeader title="보험" />
      <Tabs
        label="보험 보기"
        value={tab}
        onChange={(next) =>
          setSearchParams(next === "cases" ? {} : { tab: next }, { replace: true })
        }
        items={[...TABS]}
      />
      {tab !== "payouts" && (
        <OwnerFilter
          people={people}
          value={ownerFilter}
          onChange={setOwnerFilter}
          currentMemberId={member?.member_id}
          includeJoint={false}
        />
      )}

      {tab === "cases" && <CasesTab ownerFilter={ownerFilter} />}
      {tab === "policies" && <PoliciesTab ownerFilter={ownerFilter} focusId={target?.id ?? null} />}
      {tab === "payouts" && <PayoutsTab />}
    </>
  );
}
