import { useCallback, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Plus } from "lucide-react";
import { useLinkTarget } from "../../shared/links";
import type { OwnerFilterValue } from "../../shared/OwnerFilterBar";
import { HeaderAction, PageHeader, Tabs } from "../../shared/ui";
import { CasesTab } from "./CasesTab";
import { CreateCaseSheet } from "./CaseSheets";
import { PayoutsTab } from "./PayoutsTab";
import { RecordPayoutSheet } from "./PayoutSheets";
import { PoliciesTab } from "./PoliciesTab";
import { CreatePolicySheet } from "./PolicySheets";

const TABS = [
  { id: "cases", label: "사건·청구", add: "보험 사건 추가" },
  { id: "policies", label: "보험 계약", add: "보험 계약 추가" },
  { id: "payouts", label: "받은 보험금", add: "받은 보험금 추가" },
] as const;
type InsTab = (typeof TABS)[number]["id"];

export function InsurancePage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const target = useLinkTarget();
  const requested = params.get("tab");
  const tab = TABS.find((item) => item.id === requested) ?? TABS[0];
  const who = params.get("who") ?? "all";
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string | null>(null);

  /** What is shown stays in the address, so coming back from a case shows the same list. */
  const setParam = useCallback(
    (name: string, value: string | null) =>
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (value === null) next.delete(name);
          else next.set(name, value);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const setWho = useCallback(
    (next: OwnerFilterValue) => setParam("who", next === "all" ? null : next),
    [setParam],
  );
  const openTab = (next: InsTab) => setParam("tab", next === "cases" ? null : next);
  const add = () => setAdding(true);
  const close = () => setAdding(false);
  const onAdded = (id: string) => {
    close();
    setWho("all");
    setAdded(id);
  };

  return (
    <>
      <PageHeader
        title="보험"
        actions={
          <HeaderAction label={tab.add} onClick={add}>
            <Plus className="h-5 w-5" />
            추가
          </HeaderAction>
        }
      />
      <Tabs label="보험 보기" value={tab.id} onChange={openTab} items={[...TABS]} />

      {tab.id === "cases" && (
        <CasesTab
          who={who}
          onWho={setWho}
          review={params.get("review") === "1"}
          onReview={(next) => setParam("review", next ? "1" : null)}
          onAdd={add}
        />
      )}
      {tab.id === "policies" && (
        <PoliciesTab who={who} onWho={setWho} target={target} added={added} onAdd={add} />
      )}
      {tab.id === "payouts" && <PayoutsTab target={target} added={added} onAdd={add} />}

      <CreateCaseSheet
        open={adding && tab.id === "cases"}
        onClose={close}
        onCreated={(caseId) => void navigate(`/insurance/cases/${caseId}`)}
      />
      {adding && tab.id === "policies" && <CreatePolicySheet onClose={close} onCreated={onAdded} />}
      {adding && tab.id === "payouts" && <RecordPayoutSheet onClose={close} onSaved={onAdded} />}
    </>
  );
}
