import type { components } from "@sallimbook/api-client";
import { parseKrwBigInt } from "../../shared/format";
import type { Tone } from "../../shared/ui";

type Schema = components["schemas"];
type Claim = Schema["ClaimListItem"];
export type ClaimState = NonNullable<Claim["claim_state"]>;
export type VisitKind = NonNullable<Schema["QuickVisitInput"]["visit_kind"]>;
export type BenefitType = Schema["BenefitType"];
export type PolicyStatus = NonNullable<Schema["PolicyResponse"]["status"]>;

export const VISIT_KIND_KO: Record<string, string> = {
  outpatient: "통원 진료",
  inpatient: "입원",
  surgery: "수술",
  follow_up: "재진",
  pharmacy: "약국",
  prescription: "처방약",
  group: "묶음",
};

export const CLAIM_STATE_KO: Record<ClaimState, { label: string; tone: Tone }> = {
  draft: { label: "작성 중", tone: "neutral" },
  submitted: { label: "접수됨", tone: "neutral" },
  documents_required: { label: "서류 보완 필요", tone: "danger" },
  reviewing: { label: "심사 중", tone: "neutral" },
  decided: { label: "지급 결정", tone: "positive" },
  closed: { label: "종결", tone: "neutral" },
  withdrawn: { label: "취하", tone: "neutral" },
};

export const BENEFIT_KO: Record<BenefitType, string> = {
  reimbursement: "실손",
  fixed: "정액",
  other: "기타",
};

export const POLICY_STATUS_KO: Record<PolicyStatus, string> = {
  active: "유지 중",
  ended: "종료",
  lapsed: "실효",
};

/** The state of a claim, which older answers may leave out. */
export function claimState(claim: Pick<Claim, "claim_state">) {
  return CLAIM_STATE_KO[claim.claim_state ?? "draft"];
}

/** What the insurer decided to pay and has not paid. Zero when nothing is known to be missing. */
export function unpaidKrw(claim: Claim): bigint {
  if (claim.decided_krw == null || isOver(claim)) return 0n;
  const left = parseKrwBigInt(claim.decided_krw) - parseKrwBigInt(claim.net_received_krw);
  return left > 0n ? left : 0n;
}

/** Withdrawn or closed claims wait for nothing. */
export function isOver(claim: Pick<Claim, "claim_state">): boolean {
  return claim.claim_state === "withdrawn" || claim.claim_state === "closed";
}

/** A claim that is with the insurer and may still bring money. */
export function awaitsPayment(claim: Claim): boolean {
  if (isOver(claim) || (claim.claim_state ?? "draft") === "draft") return false;
  return claim.decided_krw == null || unpaidKrw(claim) > 0n;
}

/** The amount to expect for a claim, or an empty field when that is not known. */
export function expectedKrw(claim: Claim): string {
  const received = parseKrwBigInt(claim.net_received_krw);
  // Part of it came and the insurer named no total, so the rest is anyone's guess.
  if (claim.decided_krw == null && received !== 0n) return "";
  const left = parseKrwBigInt(claim.decided_krw ?? claim.requested_krw) - received;
  return left > 0n ? String(left) : "";
}
