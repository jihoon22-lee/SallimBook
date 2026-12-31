import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { nativeAuth } from "../../platform/nativeAuth";
import { useToast } from "../../shared/ToastProvider";

/** The only call that returns a full account number. The server records who opened it. */
export async function loadAccountNumber(accountId: string): Promise<string> {
  const res = await apiCall(() =>
    apiClient.POST("/api/v1/accounts/{account_id}/reveal", {
      params: { path: { account_id: accountId } },
    }),
  );
  return res.account_number;
}

/** Last digits kept for recognition. Lists never hold the full number. */
export function accountTail(masked: string | null): string | null {
  return masked?.replace(/[^0-9a-zA-Z]/g, "").slice(-4) || null;
}

export function useCopyAccountNumber() {
  const { toast } = useToast();
  return async (accountId: string, name: string, shown?: string | null) => {
    try {
      const number = shown ?? (await loadAccountNumber(accountId));
      const copied = await nativeAuth.copySensitiveText(number, `${name} 계좌번호`);
      toast(
        copied
          ? `${name} 계좌번호를 복사했어요.`
          : { message: "계좌번호를 복사하지 못했어요. 번호를 눌러 확인해 주세요.", tone: "error" },
      );
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };
}
