import { type components } from "@sallimbook/api-client";

export type ClaimStateValue = components["schemas"]["ClaimCreate"]["claim_state"];

export type VisitKindValue = NonNullable<components["schemas"]["QuickVisitInput"]["visit_kind"]>;

export const VISIT_KIND_KO: Record<string, string> = {
  outpatient: "통원 진료",
  inpatient: "입원",
  surgery: "수술",
  follow_up: "재진",
  pharmacy: "약국",
  prescription: "처방·약국",
  group: "묶음",
};

export const CLAIM_STATE_KO: Record<
  string,
  { label: string; tone: "neutral" | "accent" | "positive" | "warning" | "danger" }
> = {
  draft: { label: "작성 중", tone: "neutral" },
  submitted: { label: "접수됨", tone: "accent" },
  documents_required: { label: "서류 보완 필요", tone: "danger" },
  reviewing: { label: "심사 중", tone: "warning" },
  decided: { label: "지급 결정", tone: "positive" },
  closed: { label: "종결", tone: "positive" },
  withdrawn: { label: "취하", tone: "neutral" },
};
