import { queryOptions } from "@tanstack/react-query";
import { apiCall, apiClient } from "../../platform/api";
import { addDaysIso, todaySeoul } from "../../shared/format";
import { allPages } from "../../shared/pages";

/** What runs out this far ahead is worth buying now. */
export const PLAN_DAYS = 90;

/** Every replacement in use, with its next date and the stock it draws from. */
export const replacementsOptions = queryOptions({
  queryKey: ["homecare", "status"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/homecare/status", { params: { query: { cursor, limit: 100 } } }),
      ),
    ),
});

/** Replacements that were turned off. */
export const offLinksOptions = queryOptions({
  queryKey: ["homecare", "links", "off"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/appliance-consumables", {
          params: { query: { cursor, active: false, limit: 100 } },
        }),
      ),
    ),
});

/** Includes appliances that were put away. */
export const appliancesOptions = queryOptions({
  queryKey: ["homecare", "appliances", "all"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/appliances", {
          params: { query: { cursor, status: "all", limit: 100 } },
        }),
      ),
    ),
});

/** Includes consumables that were put away. */
export const consumablesOptions = queryOptions({
  queryKey: ["homecare", "consumables", "all"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/consumables", {
          params: { query: { cursor, status: "all", limit: 100 } },
        }),
      ),
    ),
});

/** Purchases still under way: planned or ordered. */
export const ordersOptions = queryOptions({
  queryKey: ["homecare", "orders"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/consumable-orders", { params: { query: { cursor, limit: 100 } } }),
      ),
    ),
});

/** One purchase, also after it is finished. */
export function orderOptions(orderId: string) {
  return queryOptions({
    queryKey: ["homecare", "order", orderId] as const,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/consumable-orders/{order_id}", {
          params: { path: { order_id: orderId } },
        }),
      ),
  });
}

export function purchasePlanOptions(today = todaySeoul()) {
  const through = addDaysIso(today, PLAN_DAYS);
  return queryOptions({
    queryKey: ["homecare", "purchase-plan", through] as const,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/homecare/purchase-plan", {
            params: { query: { cursor, through, limit: 100 } },
          }),
        ),
      ),
  });
}

/** The last few times one consumable was replaced. */
export function historyOptions(linkId: string) {
  return queryOptions({
    queryKey: ["homecare", "replacements", linkId] as const,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/appliance-consumables/{link_id}/replacements", {
          params: { path: { link_id: linkId }, query: { limit: 20 } },
        }),
      ),
  });
}
