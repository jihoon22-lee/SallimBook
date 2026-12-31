import { useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  ApiError,
  apiCall,
  apiClient,
  errorMessageKo,
  newIdempotencyKey,
} from "../../platform/api";
import { todaySeoul } from "../../shared/format";
import { useToast } from "../../shared/ToastProvider";
import { useWriteMutation } from "../../shared/useWriteMutation";

type Payment = components["schemas"]["PlanCalendarItem"];

/** Marks one month's payment, or takes the mark back. Answers what the next step back needs. */
async function save(month: string, item: Payment): Promise<Payment> {
  if (!item.checked) {
    const check = await apiCall(() =>
      apiClient.POST("/api/v1/expense-plans/{plan_id}/paid-check", {
        params: {
          path: { plan_id: item.rule_id },
          header: { "Idempotency-Key": newIdempotencyKey() },
        },
        body: { month, paid_on: item.paid_on ?? todaySeoul() },
      }),
    );
    return { ...item, ...check };
  }
  const { check_id: id, check_version: version } = item;
  if (!id || !version) throw new ApiError(409, "VERSION_CONFLICT");
  await apiCall(() =>
    apiClient.DELETE("/api/v1/expense-plans/{plan_id}/paid-check", {
      params: {
        path: { plan_id: item.rule_id },
        query: { month, check_id: id },
        header: { "If-Match": `"${version}"`, "Idempotency-Key": newIdempotencyKey() },
      },
    }),
  );
  return { ...item, checked: false, check_id: null, check_version: null };
}

export function usePaidCheck(month: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const refresh = () => {
    for (const queryKey of [["activity"], ["overview"]]) void qc.invalidateQueries({ queryKey });
    return qc.invalidateQueries({ queryKey: ["expense-calendar", month] });
  };
  const fail = (err: unknown) => toast({ message: errorMessageKo(err), tone: "error" });
  return useWriteMutation({
    mutationFn: (item: Payment) => save(month, item),
    onSuccess: async (next) => {
      await refresh();
      toast({
        message: next.checked
          ? `${next.title} 납부를 체크했어요.`
          : `${next.title} 납부 체크를 풀었어요.`,
        actionLabel: "되돌리기",
        onAction: async () => {
          try {
            await save(month, next);
            await refresh();
          } catch (err) {
            fail(err);
          }
        },
      });
    },
    onError: fail,
  });
}
