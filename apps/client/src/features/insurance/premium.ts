import { apiCall, apiClient, toApiError } from "../../platform/api";
import { todaySeoul } from "../../shared/format";
import { paymentFields } from "../../shared/PaymentMethods";

export interface PremiumDraft {
  amount: string;
  day: string;
  payment: string;
}
export const NO_PREMIUM: PremiumDraft = { amount: "", day: "", payment: "" };

/** "실손의료보험" is paid as "실손의료보험료", other names get the word added. */
export function premiumTitle(product: string): string {
  const name = product.trim().slice(0, 115).trim();
  if (name.endsWith("보험료")) return name;
  return name.endsWith("보험") ? `${name}료` : `${name} 보험료`;
}

/** The monthly plan a policy's premium is paid with. */
export function createPremiumPlan(
  policy: { product_name: string; insured_member_id?: string | null },
  premium: PremiumDraft,
  key: string,
): Promise<{ id: string }> {
  return apiCall(() =>
    apiClient.POST("/api/v1/expense-plans", {
      params: { header: { "Idempotency-Key": key } },
      body: {
        title: premiumTitle(policy.product_name),
        category: "보험료",
        expected_amount_krw: premium.amount,
        amount_mode: "fixed",
        frequency: "monthly",
        interval_count: 1,
        annual_month: null,
        due_day: Number(premium.day) || null,
        anchor_date: null,
        ...paymentFields(premium.payment),
        economic_type: "expense",
        loan_asset_id: null,
        subject_member_id: policy.insured_member_id ?? null,
        note: null,
        plan_kind: "recurring",
        budget_treatment: "included",
        tracking_mode: "plan_only",
        effective_from: todaySeoul(),
      },
    }),
  );
}

/** Links a plan to its policy. Linking twice is fine, taking another policy's plan is not. */
export async function linkPremiumPlan(policyId: string, planId: string): Promise<void> {
  try {
    await apiCall(() =>
      apiClient.POST("/api/v1/insurance/policies/{policy_id}/premium-links", {
        params: { path: { policy_id: policyId } },
        body: { rule_id: planId },
      }),
    );
  } catch (err) {
    if (toApiError(err).code !== "PREMIUM_RULE_ALREADY_LINKED") throw err;
    const { link } = await apiCall(() =>
      apiClient.GET("/api/v1/recurring-rules/{rule_id}/insurance-link", {
        params: { path: { rule_id: planId } },
      }),
    );
    if (link?.policy_id !== policyId || !link.active)
      throw new Error("다른 보험 계약에 연결된 적이 있는 지출이에요.", { cause: err });
  }
}
