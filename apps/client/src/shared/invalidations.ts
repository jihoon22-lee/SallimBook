import type { QueryClient } from "@tanstack/react-query";

/** Shared cross-screen query invalidation helpers to keep Dashboard, Reports & Activity in sync. */
export async function invalidateFinancial(
  qc: QueryClient,
  extraKeys: ReadonlyArray<readonly unknown[]> = [],
): Promise<void> {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ["overview"] }),
    qc.invalidateQueries({ queryKey: ["trends"] }),
    qc.invalidateQueries({ queryKey: ["comparison"] }),
    qc.invalidateQueries({ queryKey: ["annual-report"] }),
    qc.invalidateQueries({ queryKey: ["activity"] }),
    ...extraKeys.map((queryKey) => qc.invalidateQueries({ queryKey })),
  ]);
}

/** After a plan is added, changed or ended. */
export function invalidatePlans(qc: QueryClient): Promise<void> {
  return invalidateFinancial(qc, [
    ["expense-plans"],
    ["expense-calendar"],
    ["insurance", "summary"],
    ["insurance", "premium-links"],
  ]);
}

export async function invalidateInsurance(
  qc: QueryClient,
  extraKeys: ReadonlyArray<readonly unknown[]> = [],
): Promise<void> {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ["insurance"] }),
    qc.invalidateQueries({ queryKey: ["income"] }),
    qc.invalidateQueries({ queryKey: ["overview"] }),
    qc.invalidateQueries({ queryKey: ["annual-report"] }),
    qc.invalidateQueries({ queryKey: ["activity"] }),
    ...extraKeys.map((queryKey) => qc.invalidateQueries({ queryKey })),
  ]);
}

export async function invalidateHomecare(
  qc: QueryClient,
  extraKeys: ReadonlyArray<readonly unknown[]> = [],
): Promise<void> {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ["homecare"] }),
    qc.invalidateQueries({ queryKey: ["overview"] }),
    qc.invalidateQueries({ queryKey: ["activity"] }),
    ...extraKeys.map((queryKey) => qc.invalidateQueries({ queryKey })),
  ]);
}
