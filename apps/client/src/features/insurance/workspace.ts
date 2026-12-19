import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, ApiError } from "../../platform/api";
import { allPages } from "../../shared/pages";

type Workspace = components["schemas"]["CaseWorkspaceResponse"];

export async function loadWorkspace(id: string): Promise<Workspace> {
  const path = { case_id: id };
  const query = { case_id: id, limit: 100 };
  // Deployments may still be serving the collection endpoints during a rolling upgrade.
  const initial = await apiCall(() =>
    apiClient.GET("/api/v1/insurance/cases/{case_id}/workspace", { params: { path } }),
  ).catch((err: unknown) => {
    if (err instanceof ApiError && err.status === 404) return undefined;
    throw err;
  });
  const [item, summary, nodes, expenses, claims, payouts] = await Promise.all([
    initial?.case ??
      apiCall(() => apiClient.GET("/api/v1/insurance/cases/{case_id}", { params: { path } })),
    initial?.summary ??
      apiCall(() =>
        apiClient.GET("/api/v1/insurance/cases/{case_id}/summary", { params: { path } }),
      ),
    allPages(
      (cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/cases/{case_id}/nodes", {
            params: { path, query: { cursor, limit: 100 } },
          }),
        ),
      initial?.nodes,
    ),
    allPages(
      (cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/medical-expenses", {
            params: { query: { ...query, cursor, state: "active" } },
          }),
        ),
      initial?.expenses,
    ),
    allPages(
      (cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/claims", { params: { query: { ...query, cursor } } }),
        ),
      initial?.claims,
    ),
    allPages(
      (cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/payouts", {
            params: { query: { ...query, cursor, state: "active" } },
          }),
        ),
      initial?.payouts,
    ),
  ]);
  return { case: item, summary, nodes, expenses, claims, payouts };
}
