import { apiCall, apiClient, newIdempotencyKey } from "../../platform/api";
import { formatMonthShortKo, sanitizeKrwInput } from "../../shared/format";
import type { ToastOptions } from "../../shared/ToastProvider";

/** Creation has already committed. Never retry creation to recover an optional balance. */
export async function saveInitialBalance(
  assetId: string,
  startedOn: string,
  value: string,
  kind: "계좌" | "항목",
): Promise<ToastOptions> {
  const amount = sanitizeKrwInput(value);
  const month = startedOn.slice(0, 7);
  const registered = kind === "계좌" ? "계좌를 등록했어요." : "항목을 등록했어요.";
  if (!amount) return { message: registered };
  try {
    const current = await apiClient.GET("/api/v1/asset-months/{month}", {
      params: { path: { month }, query: { limit: 1 } },
    });
    if (current.response.status !== 404 && !current.data) throw new Error("월 조회 실패");
    const prior = current.data;
    // Adding an asset isn't consent to reopen an already confirmed statement.
    if (prior?.state === "confirmed") {
      return {
        message: `${registered} 마감한 달이라 금액은 저장하지 않았어요. 목록에서 금액을 눌러 적어 주세요.`,
        tone: "info",
        durationMs: 8000,
      };
    }
    await apiCall(() =>
      apiClient.PUT("/api/v1/asset-months/{month}/batch-values", {
        params: {
          path: { month },
          header: {
            ...(prior ? { "If-Match": '"' + prior.version + '"' } : {}),
            "Idempotency-Key": newIdempotencyKey(),
          },
        },
        body: {
          revision_id: prior?.revision_id,
          items: [
            {
              asset_id: assetId,
              input_amount_krw: amount,
              as_of_date: startedOn,
              verify_carried: false,
            },
          ],
          confirm: false,
        },
      }),
    );
    return { message: `${registered} ${formatMonthShortKo(month)} 금액도 저장했어요.` };
  } catch {
    return {
      message: `${registered} 금액이 저장됐는지는 확인하지 못했어요. 목록에서 확인해 주세요.`,
      tone: "info",
      durationMs: 8000,
    };
  }
}
