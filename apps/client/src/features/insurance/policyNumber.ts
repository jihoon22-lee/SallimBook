import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { nativeAuth } from "../../platform/nativeAuth";
import { useToast } from "../../shared/ToastProvider";
import type { Revealed } from "../auth/useReveal";

/** The only call that returns a full policy number. The server records who opened it. */
export async function loadPolicyNumber(policyId: string): Promise<Revealed<string>> {
  const res = await apiCall(() =>
    apiClient.POST("/api/v1/insurance/policies/{policy_id}/reveal", {
      params: { path: { policy_id: policyId } },
    }),
  );
  return { value: res.policy_number, seconds: Math.max(5, res.display_for_seconds) };
}

/** Last digits kept for recognition. Lists never hold the full number. */
export function policyTail(masked: string | null): string | null {
  return masked?.replace(/[^0-9a-zA-Z]/g, "").slice(-4) || null;
}

export function useCopyPolicyNumber() {
  const { toast } = useToast();
  return async (policyId: string, name: string, shown?: string | null) => {
    try {
      const number = shown ?? (await loadPolicyNumber(policyId)).value;
      const copied = await nativeAuth.copySensitiveText(number, `${name} 증권번호`);
      toast(
        copied
          ? `${name} 증권번호를 복사했어요.`
          : { message: "증권번호를 복사하지 못했어요. 번호를 눌러 확인해 주세요.", tone: "error" },
      );
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };
}
