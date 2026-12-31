import { useState } from "react";
import { useSearchParams } from "react-router";
import { useLinkTarget } from "../../shared/links";
import { useMonth } from "../../shared/MonthContext";
import {
  OwnerFilter,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { MonthStepper, PageHeader, Tabs } from "../../shared/ui";
import { useAuth } from "../auth/AuthProvider";
import { CardsTab } from "./CardsTab";
import { ExpensePlansTab } from "./ExpensePlansTab";
import { IncomeAndBonusTab } from "./IncomeAndBonusTab";
import { MonthlyFlowTab } from "./MonthlyFlowTab";
import { PaymentCalendarTab } from "./PaymentCalendarTab";

const TABS = [
  { id: "plans", label: "지출 계획" },
  { id: "calendar", label: "납부 일정" },
  { id: "income", label: "수입·상여" },
  { id: "cards", label: "카드" },
  { id: "flow", label: "월별 흐름" },
] as const;
type FlowTab = (typeof TABS)[number]["id"];

export function MoneyFlowPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const target = useLinkTarget();
  const requested = searchParams.get("tab");
  const tab: FlowTab = TABS.find((item) => item.id === requested)?.id ?? "plans";
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const { member } = useAuth();
  const { month } = useMonth();
  const { data: people } = useHouseholdPeople();
  const focusId = target?.id ?? null;

  return (
    <>
      <PageHeader title="지출·수입" />
      <Tabs
        label="지출·수입 보기"
        value={tab}
        onChange={(next) =>
          setSearchParams(next === "plans" ? {} : { tab: next }, { replace: true })
        }
        items={[...TABS]}
      />
      {tab !== "flow" && (
        <OwnerFilter
          people={people}
          value={ownerFilter}
          onChange={setOwnerFilter}
          currentMemberId={member?.member_id}
          aside={tab === "calendar" || tab === "income" ? <MonthStepper /> : undefined}
        />
      )}

      {tab === "plans" && <ExpensePlansTab ownerFilter={ownerFilter} focusId={focusId} />}
      {tab === "calendar" && <PaymentCalendarTab month={month} ownerFilter={ownerFilter} />}
      {tab === "income" && <IncomeAndBonusTab month={month} ownerFilter={ownerFilter} />}
      {tab === "cards" && <CardsTab ownerFilter={ownerFilter} focusId={focusId} />}
      {tab === "flow" && <MonthlyFlowTab month={month} />}
    </>
  );
}
