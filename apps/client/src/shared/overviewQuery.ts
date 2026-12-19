import { queryOptions } from "@tanstack/react-query";
import { apiCall, apiClient } from "../platform/api";

export function overviewOptions(month: string) {
  return queryOptions({
    queryKey: ["overview", month] as const,
    queryFn: () =>
      apiCall(() => apiClient.GET("/api/v1/household-overview", { params: { query: { month } } })),
  });
}
