import { queryOptions } from "@tanstack/react-query";
import { apiCall, apiClient } from "../platform/api";
import { allPages } from "./pages";

/* Complete lists that several screens read, each loaded and refreshed under one key. */

export const accountsOptions = queryOptions({
  queryKey: ["accounts"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/accounts", {
          params: { query: { cursor, status: "active", limit: 200 } },
        }),
      ),
    ),
});

/** Includes accounts that are no longer in use. */
export const allAccountsOptions = queryOptions({
  queryKey: ["accounts", "all"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/accounts", {
          params: { query: { cursor, status: "all", limit: 200 } },
        }),
      ),
    ),
});

/** Includes assets and loans that are no longer held. */
export const allAssetsOptions = queryOptions({
  queryKey: ["assets", "all"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/assets", {
          params: { query: { cursor, status: "all", limit: 200 } },
        }),
      ),
    ),
});

export const cardsOptions = queryOptions({
  queryKey: ["cards"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/cards", {
          params: { query: { cursor, status: "active", limit: 100 } },
        }),
      ),
    ),
});

/** Includes cards that are no longer in use. */
export const allCardsOptions = queryOptions({
  queryKey: ["cards", "all"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/cards", {
          params: { query: { cursor, status: "all", limit: 100 } },
        }),
      ),
    ),
});

export const expensePlansOptions = queryOptions({
  queryKey: ["expense-plans"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/expense-plans", {
          params: { query: { cursor, limit: 200 } },
        }),
      ),
    ),
});

/** Every payment due in one month, with whether it has been marked as paid. */
export function calendarOptions(month: string) {
  return queryOptions({
    queryKey: ["expense-calendar", month] as const,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/expense-plans/calendar", { params: { query: { month } } }),
      ),
  });
}

/** One month's amounts, or null when nothing has been written for that month yet. */
export function assetMonthOptions(month: string) {
  return queryOptions({
    queryKey: ["asset-month", month] as const,
    queryFn: async () => {
      try {
        return await allPages((cursor) =>
          apiCall(() =>
            apiClient.GET("/api/v1/asset-months/{month}", {
              params: { path: { month }, query: { cursor, limit: 200 } },
            }),
          ),
        );
      } catch (err) {
        const { status, code } = err as { status?: number; code?: string };
        if (status === 404 || code === "MONTH_NOT_FOUND") return null;
        throw err;
      }
    },
  });
}
