import { useState } from "react";
import {
  queryOptions,
  useQuery,
  type QueryClient,
  type QueryKey,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { apiCall, apiClient } from "../../platform/api";
import { invalidateInsurance, invalidatePlans } from "../../shared/invalidations";
import { allPages } from "../../shared/pages";
import { loadWorkspace } from "./workspace";

/* The first three lists may be kept on the phone. Everything else has its own second key so that
   notes and receipt details stay on the server. */

export const casesOptions = queryOptions({
  queryKey: ["insurance", "cases"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/cases", { params: { query: { cursor, limit: 100 } } }),
      ),
    ),
});

export const policiesOptions = queryOptions({
  queryKey: ["insurance", "policies"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/policies", { params: { query: { cursor, limit: 100 } } }),
      ),
    ),
});

/** Deposits that count. Cancelled and corrected ones stay out. */
export const payoutsOptions = queryOptions({
  queryKey: ["insurance", "payouts"] as const,
  queryFn: () =>
    allPages((cursor) =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/payouts", {
          params: { query: { cursor, state: "active", limit: 100 } },
        }),
      ),
    ),
});

export const insuranceSummaryOptions = queryOptions({
  queryKey: ["insurance", "summary"] as const,
  queryFn: () => apiCall(() => apiClient.GET("/api/v1/insurance/summary")),
});

export const workspaceOptions = (caseId: string) =>
  queryOptions({
    queryKey: ["insurance", "workspace", caseId] as const,
    queryFn: () => loadWorkspace(caseId),
    retry: false,
  });

export const caseOptions = (id: string) =>
  queryOptions({
    queryKey: ["insurance", "case", id] as const,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/cases/{case_id}", { params: { path: { case_id: id } } }),
      ),
  });

export const policyOptions = (id: string) =>
  queryOptions({
    queryKey: ["insurance", "policy", id] as const,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/policies/{policy_id}", {
          params: { path: { policy_id: id } },
        }),
      ),
  });

export const visitOptions = (caseId: string, id: string) =>
  queryOptions({
    queryKey: ["insurance", "visit", id] as const,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/cases/{case_id}/nodes/{node_id}", {
          params: { path: { case_id: caseId, node_id: id } },
        }),
      ),
  });

export const expenseOptions = (id: string) =>
  queryOptions({
    queryKey: ["insurance", "expense", id] as const,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/medical-expenses/{resource_id}", {
          params: { path: { resource_id: id } },
        }),
      ),
  });

export const refundsOptions = (expenseId: string) =>
  queryOptions({
    queryKey: ["insurance", "refunds", expenseId] as const,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/medical-expenses/{resource_id}/refunds", {
            params: { path: { resource_id: expenseId }, query: { cursor } },
          }),
        ),
      ),
    select: activeOnly,
  });

export const claimOptions = (id: string) =>
  queryOptions({
    queryKey: ["insurance", "claim", id] as const,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/claims/{claim_id}", {
          params: { path: { claim_id: id } },
        }),
      ),
  });

export const claimsOptions = (filter: {
  case_id?: string;
  policy_id?: string;
  expense_id?: string;
}) =>
  queryOptions({
    queryKey: ["insurance", "claims", filter] as const,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/claims", {
            params: { query: { ...filter, cursor, limit: 100 } },
          }),
        ),
      ),
  });

/** Deposits for one claim. Naming its case too makes each one say how much of it is for the case. */
export const claimPayoutsOptions = (caseId: string, claimId: string) =>
  queryOptions({
    queryKey: ["insurance", "claim-payouts", claimId] as const,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/payouts", {
            params: {
              query: { case_id: caseId, claim_id: claimId, state: "active", cursor, limit: 100 },
            },
          }),
        ),
      ),
  });

export const payoutOptions = (id: string) =>
  queryOptions({
    queryKey: ["insurance", "payout", id] as const,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/payouts/{resource_id}", {
          params: { path: { resource_id: id } },
        }),
      ),
  });

export const returnsOptions = (payoutId: string) =>
  queryOptions({
    queryKey: ["insurance", "returns", payoutId] as const,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/payouts/{resource_id}/returns", {
            params: { path: { resource_id: payoutId }, query: { cursor } },
          }),
        ),
      ),
    select: activeOnly,
  });

export const premiumLinksOptions = (policyId: string) =>
  queryOptions({
    queryKey: ["insurance", "premium-links", policyId] as const,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/policies/{policy_id}/premium-links", {
            params: { path: { policy_id: policyId }, query: { cursor, limit: 100 } },
          }),
        ),
      ),
  });

/** A cancelled refund or return stays in the history but no longer counts. */
function activeOnly<T extends { cash: { state: string } }>(page: { items: T[] }): T[] {
  return page.items.filter((item) => item.cash.state === "active");
}

/**
 * A record read again whenever its screen opens. `latest` is missing while an answer is on its
 * way, so an action never starts from a version that this app itself has just replaced.
 */
export function useLatest<Raw, Data, Key extends QueryKey>(
  options: UseQueryOptions<Raw, Error, Data, Key>,
) {
  const query = useQuery({ ...options, staleTime: 0, refetchOnMount: "always" });
  const { data, isError, isFetchedAfterMount, isFetching } = query;
  return { query, latest: isFetchedAfterMount && !isFetching && !isError ? data : undefined };
}

/**
 * The record a form starts from. It stays the same while the form is open: a change made
 * elsewhere shows up as `changed` and as a 409, never as a silent overwrite.
 */
export function useOpened<Data extends { version: number }, Key extends QueryKey>(
  options: UseQueryOptions<Data, Error, Data, Key>,
  start?: Data,
) {
  const { query, latest } = useLatest(options);
  const [opened, setOpened] = useState(start);
  if (!opened && latest) setOpened(latest);
  return {
    opened,
    query,
    changed: Boolean(opened && latest && latest.version !== opened.version),
  };
}

/** Lists read again before a form closes, but a slow connection must not hold the form open. */
const soon = (work: Promise<unknown>) =>
  Promise.race([work, new Promise((resolve) => window.setTimeout(resolve, 4000))]);

export const refreshInsurance = (qc: QueryClient) => soon(invalidateInsurance(qc));

/** After a premium's plan was written or linked. */
export const refreshPremiums = (qc: QueryClient) =>
  soon(Promise.all([invalidateInsurance(qc), invalidatePlans(qc)]));
