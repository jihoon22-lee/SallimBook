import {
  type OwnerFilterValue,
  useHouseholdPeople,
  ownerMatches,
  personLabel,
} from "../../shared/OwnerFilterBar";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import { useMonth } from "../../shared/MonthContext";
import { useAuth } from "../auth/AuthProvider";
import { useState, useRef, useEffect, useMemo } from "react";
import { type components } from "@sallimbook/api-client";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { nativeAuth } from "../../platform/nativeAuth";
import { PageSkeleton, ErrorBanner, EmptyState, Badge } from "../../shared/Skeleton";
import { Plus, Landmark, Pencil, EyeOff, Eye, Copy } from "lucide-react";
import { ACCOUNT_TYPE_KO, ASSET_CATEGORY_KO } from "./assetLabels";
import { formatKrw } from "../../shared/format";
import { CreateAccountSheet, EditAccountSheet } from "./AccountSheets";
import { invalidateFinancial } from "../../shared/invalidations";
import { CreateAssetSheet, EditAssetSheet } from "./AssetSheets";

export function HoldingsSection({
  ownerFilter,
  focusId,
}: {
  ownerFilter: OwnerFilterValue;
  focusId?: string | null;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { month } = useMonth();
  const { appLock } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [sheetKind, setSheetKind] = useState<"account" | "asset" | null>(null);
  const [editingAccount, setEditingAccount] = useState<{
    account: components["schemas"]["AccountResponse"];
    focusNumber?: boolean;
  } | null>(null);
  const [editingAsset, setEditingAsset] = useState<components["schemas"]["AssetResponse"] | null>(
    null,
  );
  const [revealedNumbers, setRevealedNumbers] = useState<Record<string, string>>({});
  const revealTimersRef = useRef<Map<string, number>>(new Map());

  const clearAllRevealed = () => {
    revealTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
    revealTimersRef.current.clear();
    setRevealedNumbers({});
  };

  useEffect(() => {
    if (appLock?.locked) clearAllRevealed();
  }, [appLock?.locked]);

  useEffect(() => {
    const timers = revealTimersRef.current;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") clearAllRevealed();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  const accountsQuery = useQuery({
    queryKey: ["accounts"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/accounts", {
            params: { query: { cursor, status: "active", limit: 200 } },
          }),
        ),
      ),
  });

  const assetsQuery = useQuery({
    queryKey: ["assets"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/assets", {
            params: { query: { cursor, status: "active", limit: 200 } },
          }),
        ),
      ),
  });

  const overviewQuery = useQuery({
    queryKey: ["overview", month],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/household-overview", {
          params: { query: { month } },
        }),
      ),
  });

  const balanceByAssetId = useMemo(() => {
    const map = new Map<string, { amount: string | null; basisMonth: string | null }>();
    for (const item of overviewQuery.data?.holdings.items ?? []) {
      map.set(item.asset_id, {
        amount: item.owned_amount_krw,
        basisMonth: item.basis_month,
      });
    }
    return map;
  }, [overviewQuery.data]);

  const revealAccount = async (accountId: string) => {
    if (revealedNumbers[accountId]) {
      const existing = revealTimersRef.current.get(accountId);
      if (existing !== undefined) {
        window.clearTimeout(existing);
        revealTimersRef.current.delete(accountId);
      }
      setRevealedNumbers((prev) => {
        const next = { ...prev };
        delete next[accountId];
        return next;
      });
      return;
    }
    try {
      const res = await apiCall(() =>
        apiClient.POST("/api/v1/accounts/{account_id}/reveal", {
          params: { path: { account_id: accountId } },
        }),
      );
      setRevealedNumbers((prev) => ({ ...prev, [accountId]: res.account_number }));
      const ttlMs = Math.max(5, res.display_for_seconds ?? 30) * 1000;
      const prevTimer = revealTimersRef.current.get(accountId);
      if (prevTimer !== undefined) window.clearTimeout(prevTimer);
      const timerId = window.setTimeout(() => {
        revealTimersRef.current.delete(accountId);
        setRevealedNumbers((prev) => {
          if (!(accountId in prev)) return prev;
          const next = { ...prev };
          delete next[accountId];
          return next;
        });
      }, ttlMs);
      revealTimersRef.current.set(accountId, timerId);
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  const copyAccountNumber = async (accountId: string, label: string) => {
    try {
      let num = revealedNumbers[accountId];
      if (!num) {
        const res = await apiCall(() =>
          apiClient.POST("/api/v1/accounts/{account_id}/reveal", {
            params: { path: { account_id: accountId } },
          }),
        );
        num = res.account_number;
      }
      const ok = await nativeAuth.copySensitiveText(num, `${label} 계좌번호`);
      toast(ok ? `${label} 계좌번호를 복사했어요.` : "복사하지 못했어요.");
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  if (accountsQuery.isLoading || assetsQuery.isLoading) return <PageSkeleton />;
  if (accountsQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(accountsQuery.error)}
        onRetry={() => {
          void accountsQuery.refetch();
          void assetsQuery.refetch();
        }}
      />
    );
  }

  const accounts = (accountsQuery.data?.items ?? []).filter((acc) =>
    ownerMatches(ownerFilter, acc.asset.owner_member_id, acc.asset.ownership_kind),
  );
  const accountAssetIds = new Set((accountsQuery.data?.items ?? []).map((a) => a.asset_id));
  const standaloneAssets = (assetsQuery.data?.items ?? []).filter(
    (asset) =>
      !accountAssetIds.has(asset.id) &&
      ownerMatches(ownerFilter, asset.owner_member_id, asset.ownership_kind),
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSheetKind("account")}
          className="sb-btn-primary !min-h-10 text-xs"
        >
          <Plus className="h-4 w-4" />
          계좌 추가 (은행·증권·연금)
        </button>
        <button
          type="button"
          onClick={() => setSheetKind("asset")}
          className="sb-btn-secondary !min-h-10 text-xs"
        >
          <Plus className="h-4 w-4" />
          부동산·대출·기타 자산 추가
        </button>
      </div>

      {/* Accounts List */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-sm font-bold text-[var(--text-secondary)]">
            계좌 ({accounts.length})
          </h2>
          <span className="text-xs text-[var(--text-muted)]">
            은행·증권·개인연금·IRP 계좌번호 바로 보기
          </span>
        </div>

        {accounts.length === 0 ? (
          <EmptyState
            icon={<Landmark className="h-6 w-6" />}
            title="등록된 계좌가 없어요"
            description="주거래 통장, 증권 계좌, 연금저축·IRP를 등록해 두면 월말 업데이트가 쉬워져요."
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {accounts.map((acc) => {
              const revealed = revealedNumbers[acc.id];
              const bal = balanceByAssetId.get(acc.asset_id);
              const isFocused = Boolean(
                focusId && (acc.id === focusId || acc.asset_id === focusId),
              );
              return (
                <article
                  key={acc.id}
                  className={`sb-card p-4 space-y-2.5 ${
                    isFocused
                      ? "ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg)]"
                      : ""
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="accent">
                          {ACCOUNT_TYPE_KO[acc.account_type] ?? acc.account_type}
                        </Badge>
                        <Badge tone="neutral">
                          {personLabel(people, acc.asset.owner_member_id, acc.asset.ownership_kind)}
                        </Badge>
                        {acc.asset.inclusion_status === "excluded" && (
                          <Badge tone="warning">별도 관리</Badge>
                        )}
                      </div>
                      <h3 className="mt-1.5 truncate text-base font-bold text-[var(--text)]">
                        {acc.asset.name}
                      </h3>
                      <p className="text-xs text-[var(--text-muted)]">
                        {acc.institution_name}
                        {acc.purpose ? ` · ${acc.purpose}` : ""}
                      </p>
                      {bal && bal.amount !== null && (
                        <p className="mt-1 text-sm font-extrabold text-[var(--text)] tabular-nums">
                          {formatKrw(bal.amount)}
                          {bal.basisMonth && bal.basisMonth !== month ? (
                            <span className="ml-1.5 text-[11px] font-normal text-[var(--text-muted)]">
                              ({bal.basisMonth} 기준)
                            </span>
                          ) : null}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setEditingAccount({ account: acc })}
                      aria-label={`${acc.asset.name} 수정`}
                      className="shrink-0 rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                  </div>

                  {acc.has_number ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--surface-subtle)] px-3 py-2">
                      <span className="truncate font-mono text-xs font-semibold text-[var(--text)] tabular-nums">
                        {revealed ?? acc.masked_number ?? "번호 저장됨"}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void revealAccount(acc.id)}
                          aria-label={revealed ? "계좌번호 숨기기" : "계좌번호 보기"}
                          className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--surface)]"
                        >
                          {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void copyAccountNumber(acc.id, acc.asset.name)}
                          aria-label="계좌번호 복사"
                          className="rounded-lg p-1.5 text-[var(--accent-text)] hover:bg-[var(--surface)]"
                        >
                          <Copy className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setEditingAccount({ account: acc, focusNumber: true })}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)]/60 px-3 py-2 text-xs text-[var(--text-muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                    >
                      <span>계좌번호 미등록</span>
                      <span className="inline-flex items-center gap-1 font-semibold text-[var(--accent-text)]">
                        <Plus className="h-3.5 w-3.5" />
                        번호 추가
                      </span>
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Non-Account Assets & Liabilities */}
      <section className="space-y-2.5">
        <h2 className="px-1 text-sm font-bold text-[var(--text-secondary)]">
          부동산·보증금·대출·기타 ({standaloneAssets.length})
        </h2>

        {standaloneAssets.length === 0 ? (
          <div className="sb-card-subtle px-4 py-6 text-center text-xs text-[var(--text-muted)]">
            계좌 외 부동산, 전세 보증금, 주택담보대출 등을 추가해 보세요.
          </div>
        ) : (
          <div className="sb-card divide-y divide-[var(--border)]/70">
            {standaloneAssets.map((asset) => {
              const bal = balanceByAssetId.get(asset.id);
              return (
                <div key={asset.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={asset.kind === "liability" ? "danger" : "neutral"}>
                        {asset.kind === "liability"
                          ? "부채"
                          : (ASSET_CATEGORY_KO[asset.category] ?? asset.category)}
                      </Badge>
                      <Badge tone="neutral">
                        {personLabel(people, asset.owner_member_id, asset.ownership_kind)}
                      </Badge>
                      {asset.inclusion_status === "excluded" && (
                        <Badge tone="warning">별도 관리</Badge>
                      )}
                    </div>
                    <p className="mt-1 truncate text-sm font-bold text-[var(--text)]">
                      {asset.name}
                    </p>
                    {asset.note && (
                      <p className="truncate text-xs text-[var(--text-muted)]">{asset.note}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {bal && bal.amount !== null && (
                      <span
                        className={`text-sm font-extrabold tabular-nums ${
                          asset.kind === "liability" ? "text-[var(--danger)]" : "text-[var(--text)]"
                        }`}
                      >
                        {formatKrw(bal.amount)}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setEditingAsset(asset)}
                      aria-label={`${asset.name} 수정`}
                      className="shrink-0 rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Create Account Sheet */}
      <CreateAccountSheet
        open={sheetKind === "account"}
        onClose={() => setSheetKind(null)}
        onCreated={() => {
          setSheetKind(null);
          void invalidateFinancial(qc, [["accounts"], ["assets"], ["asset-month"]]);
        }}
      />

      {/* Create Asset Sheet */}
      <CreateAssetSheet
        open={sheetKind === "asset"}
        onClose={() => setSheetKind(null)}
        onCreated={() => {
          setSheetKind(null);
          void invalidateFinancial(qc, [["assets"], ["asset-month"]]);
        }}
      />

      {/* Edit Account Sheet */}
      <EditAccountSheet
        target={editingAccount}
        onClose={() => setEditingAccount(null)}
        onSaved={(accountId) => {
          setEditingAccount(null);
          if (accountId) {
            setRevealedNumbers((prev) => {
              const next = { ...prev };
              delete next[accountId];
              return next;
            });
          }
          void invalidateFinancial(qc, [["accounts"], ["assets"], ["asset-month"]]);
        }}
      />

      {/* Edit Standalone Asset Sheet */}
      <EditAssetSheet
        asset={editingAsset}
        onClose={() => setEditingAsset(null)}
        onSaved={() => {
          setEditingAsset(null);
          void invalidateFinancial(qc, [["assets"], ["asset-month"]]);
        }}
      />
    </div>
  );
}
