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
import { ExpensePlansTab } from "./ExpensePlansTab";
import { PaymentCalendarTab } from "./PaymentCalendarTab";
import { IncomeAndBonusTab } from "./IncomeAndBonusTab";
import { CardsTab } from "./CardsTab";
import { MonthlyFlowTab } from "./MonthlyFlowTab";

type FlowTab = "plans" | "calendar" | "income" | "cards" | "flow";

export function MoneyFlowPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as FlowTab | null;
  const tab: FlowTab =
    rawTab && ["plans", "calendar", "income", "cards", "flow"].includes(rawTab) ? rawTab : "plans";
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const { member } = useAuth();
  const { month } = useMonth();
  const { data: people } = useHouseholdPeople();

  const handleTabChange = (next: FlowTab) => {
    setSearchParams(next === "plans" ? {} : { tab: next }, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">
          지출·수입·카드
        </h1>
        <p className="text-xs text-[var(--text-muted)]">
          월 지출 계획부터 자동 납부 캘린더, 수입·상여, 카드 정보까지 한곳에서 관리해요.
        </p>
      </div>

      <SegmentedTabs
        value={tab}
        onChange={handleTabChange}
        items={[
          { id: "plans", label: "지출 계획" },
          { id: "calendar", label: "납부 캘린더" },
          { id: "income", label: "수입·상여" },
          { id: "cards", label: "카드" },
          { id: "flow", label: "월별 흐름" },
        ]}
      />

      {tab !== "flow" && (
        <OwnerFilterBar
          people={people}
          value={ownerFilter}
          onChange={setOwnerFilter}
          currentMemberId={member?.member_id}
        />
      )}

      {tab === "plans" && (
        <ExpensePlansTab ownerFilter={ownerFilter} focusId={searchParams.get("focus")} />
      )}
      {tab === "calendar" && <PaymentCalendarTab month={month} ownerFilter={ownerFilter} />}
      {tab === "income" && <IncomeAndBonusTab month={month} ownerFilter={ownerFilter} />}
      {tab === "cards" && (
        <CardsTab ownerFilter={ownerFilter} focusId={searchParams.get("focus")} />
      )}
      {tab === "flow" && <MonthlyFlowTab month={month} />}
    </div>
  );
}
