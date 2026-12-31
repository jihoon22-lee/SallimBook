import { queryOptions } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient } from "../platform/api";

type Response = components["schemas"]["HouseholdOverviewResponse"];
type Item = Response["holdings"]["items"][number];
type Added = "upcoming_payments" | "attention";

export type Holding = Omit<Item, "display_group"> & Partial<Pick<Item, "display_group">>;

/**
 * The first paint can come from the copy an earlier version saved on the phone, so every field
 * added after 2.1 is optional here.
 */
export type Overview = Omit<Response, Added | "holdings"> &
  Partial<Pick<Response, Added>> & {
    holdings: Omit<Response["holdings"], "items"> & { items: Holding[] };
  };

export function overviewOptions(month: string) {
  return queryOptions({
    queryKey: ["overview", month] as const,
    queryFn: (): Promise<Overview> =>
      apiCall(() => apiClient.GET("/api/v1/household-overview", { params: { query: { month } } })),
  });
}
