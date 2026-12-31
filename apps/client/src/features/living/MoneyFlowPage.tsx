import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { BottomSheet } from "../../shared/BottomSheet";
import { currentMonthSeoul } from "../../shared/format";
import { invalidateFinancial, invalidatePlans } from "../../shared/invalidations";
import { useLinkTarget } from "../../shared/links";
import { useMonth } from "../../shared/MonthContext";
import {
  OwnerFilter,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { HeaderAction, MonthStepper, PageHeader, Row, Rows, Tabs } from "../../shared/ui";
import { useAuth } from "../auth/AuthProvider";
import { BonusSheet } from "./BonusSheet";
import { CreateCardSheet } from "./CardSheets";
import { CardsTab } from "./CardsTab";
import { CreateExpensePlanSheet } from "./ExpensePlanSheets";
import { ExpensePlansTab } from "./ExpensePlansTab";
import { IncomeAndBonusTab } from "./IncomeAndBonusTab";
import { CreateExpectedIncomeSheet, CreateIncomeSheet } from "./IncomeSheets";
import { MonthlyFlowTab } from "./MonthlyFlowTab";
import { PaymentCalendarTab } from "./PaymentCalendarTab";
import { PlanSheet } from "./PlanSheet";

const TABS = [
  { id: "plans", label: "지출 계획" },
  { id: "calendar", label: "납부 일정" },
  { id: "income", label: "수입·상여" },
  { id: "cards", label: "카드" },
  { id: "flow", label: "월별 흐름" },
] as const;
type FlowTab = (typeof TABS)[number]["id"];
type Adding = "plan" | "card" | "choose-income" | "received" | "expected" | "bonus";

/** What the header's 추가 adds on each tab. */
const ADD: Partial<Record<FlowTab, { label: string; opens: Adding }>> = {
  plans: { label: "지출 계획 추가", opens: "plan" },
  calendar: { label: "지출 계획 추가", opens: "plan" },
  income: { label: "수입 추가", opens: "choose-income" },
  cards: { label: "카드 추가", opens: "card" },
};

export function MoneyFlowPage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const target = useLinkTarget();
  const requested = searchParams.get("tab");
  const tab: FlowTab = TABS.find((item) => item.id === requested)?.id ?? "plans";
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const [adding, setAdding] = useState<Adding | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ id: string; month: string } | null>(null);
  const { member } = useAuth();
  const { month } = useMonth();
  const { data: people } = useHouseholdPeople();

  const showEveryone = useCallback(() => setOwnerFilter("all"), []);
  const openPlanNow = useCallback((id: string) => setPlan({ id, month: currentMonthSeoul() }), []);
  const openPlanOfMonth = useCallback((id: string) => setPlan({ id, month }), [month]);
  const openTab = (next: FlowTab) =>
    setSearchParams(next === "plans" ? {} : { tab: next }, { replace: true });
  const close = () => setAdding(null);
  const onAdded = (id: string) => {
    close();
    setOwnerFilter("all");
    setAdded(id);
  };
  const onIncomeAdded = (id: string) => {
    onAdded(id);
    void invalidateFinancial(qc, [["income"]]);
  };
  const add = ADD[tab];

  return (
    <>
      <PageHeader
        title="지출·수입"
        actions={
          add && (
            <HeaderAction label={add.label} onClick={() => setAdding(add.opens)}>
              <Plus className="h-5 w-5" />
              추가
            </HeaderAction>
          )
        }
      />
      <Tabs label="지출·수입 보기" value={tab} onChange={openTab} items={[...TABS]} />
      {tab !== "flow" && (
        <OwnerFilter
          people={people}
          value={ownerFilter}
          onChange={setOwnerFilter}
          aside={tab === "calendar" || tab === "income" ? <MonthStepper /> : undefined}
        />
      )}

      {tab === "plans" && (
        <ExpensePlansTab
          ownerFilter={ownerFilter}
          onShowEveryone={showEveryone}
          target={target}
          added={added}
          onOpenPlan={openPlanNow}
          onAdd={() => setAdding("plan")}
        />
      )}
      {tab === "calendar" && (
        <PaymentCalendarTab
          month={month}
          ownerFilter={ownerFilter}
          onShowEveryone={showEveryone}
          target={target}
          onOpenPlan={openPlanOfMonth}
          onAdd={() => setAdding("plan")}
        />
      )}
      {tab === "income" && (
        <IncomeAndBonusTab
          month={month}
          ownerFilter={ownerFilter}
          onShowEveryone={showEveryone}
          target={target}
          added={added}
          onAddExpected={() => setAdding("expected")}
        />
      )}
      {tab === "cards" && (
        <CardsTab
          ownerFilter={ownerFilter}
          onShowEveryone={showEveryone}
          target={target}
          added={added}
          onAdd={() => setAdding("card")}
        />
      )}
      {tab === "flow" && (
        <div className="pt-3.5">
          <MonthlyFlowTab />
        </div>
      )}

      {plan && <PlanSheet planId={plan.id} month={plan.month} onClose={() => setPlan(null)} />}
      <CreateExpensePlanSheet
        open={adding === "plan"}
        onClose={close}
        onCreated={(id) => {
          onAdded(id);
          openTab("plans");
          void invalidatePlans(qc);
        }}
      />
      <CreateCardSheet
        open={adding === "card"}
        onClose={close}
        onCreated={(id) => {
          onAdded(id);
          void invalidateFinancial(qc, [["cards"]]);
        }}
      />
      <BottomSheet open={adding === "choose-income"} onClose={close} title="무엇을 추가할까요?">
        <Rows>
          <Row
            title="받은 수입"
            sub="월급, 상여금, 부수입"
            onOpen={() => setAdding("received")}
            chevron
          />
          <Row
            title="다달이 들어올 수입"
            sub="적어 두면 받았을 때 한 번에 기록해요"
            onOpen={() => setAdding("expected")}
            chevron
          />
          <Row
            title="상여·성과급"
            sub="예정된 금액과 주식 지급까지"
            onOpen={() => setAdding("bonus")}
            chevron
          />
        </Rows>
      </BottomSheet>
      <CreateIncomeSheet
        open={adding === "received"}
        month={month}
        defaultMemberId={member?.member_id ?? ""}
        onClose={close}
        onCreated={onIncomeAdded}
      />
      <CreateExpectedIncomeSheet
        open={adding === "expected"}
        defaultMemberId={member?.member_id ?? ""}
        onClose={close}
        onCreated={onIncomeAdded}
      />
      {adding === "bonus" && (
        <BonusSheet
          defaultMemberId={member?.member_id ?? ""}
          onClose={close}
          onSaved={onIncomeAdded}
        />
      )}
    </>
  );
}
