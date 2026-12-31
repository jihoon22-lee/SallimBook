import { useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient } from "../../platform/api";
import { todaySeoul } from "../../shared/format";
import { invalidateHomecare } from "../../shared/invalidations";
import { useToast } from "../../shared/ToastProvider";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { homecareErrorKo, keepConsumable, keepSaved } from "./actions";
import { appliancesOptions } from "./queries";

interface Kept {
  id: string;
  name: string;
  version: number;
}

export function patchAppliance(
  item: { id: string; version: number },
  body: components["schemas"]["AppliancePatch"],
) {
  return apiCall(() =>
    apiClient.PATCH("/api/v1/appliances/{appliance_id}", {
      params: { path: { appliance_id: item.id }, header: { "If-Match": `"${item.version}"` } },
      body,
    }),
  );
}

export function patchConsumable(
  item: { id: string; version: number },
  body: components["schemas"]["ConsumablePatch"],
) {
  return apiCall(() =>
    apiClient.PATCH("/api/v1/consumables/{consumable_id}", {
      params: { path: { consumable_id: item.id }, header: { "If-Match": `"${item.version}"` } },
      body,
    }),
  );
}

/** Puts something away without losing its records, or takes it back into use. */
export function useArchive(kind: "appliance" | "consumable", onDone?: (item: Kept) => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const mutation = useWriteMutation({
    mutationFn: async ({ item, ended }: { item: Kept; ended: boolean }): Promise<Kept> => {
      const body = { ended_on: ended ? todaySeoul() : null };
      if (kind === "appliance") {
        const saved = await patchAppliance(item, body);
        keepSaved(qc, appliancesOptions, saved);
        return saved;
      }
      const saved = await patchConsumable(item, body);
      keepConsumable(qc, saved);
      return saved;
    },
    onSuccess: async (saved, { ended }) => {
      onDone?.(saved);
      toast(
        ended
          ? {
              message: `${saved.name} 보관했어요.`,
              actionLabel: "되돌리기",
              onAction: () => mutation.mutate({ item: saved, ended: false }),
            }
          : `${saved.name} 다시 써요.`,
      );
      await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });
  return mutation;
}
