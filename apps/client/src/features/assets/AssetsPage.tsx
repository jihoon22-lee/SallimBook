import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  Archive,
  ArrowRightLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  Landmark,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Unlock,
  Wallet,
} from "lucide-react";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { nativeAuth } from "../../platform/nativeAuth";
import { useAuth } from "../auth/AuthProvider";
import { useMonth } from "../../shared/MonthContext";
import {
  formatKrw,
  formatKrwInputDisplay,
  formatKrwSigned,
  formatMonthKo,
  parseKrwBigInt,
  sanitizeKrwInput,
  shiftMonth,
  todaySeoul,
} from "../../shared/format";
import {
  OwnerFilterBar,
  OwnerSelect,
  ownerMatches,
  personLabel,
  useHouseholdPeople,
} from "../../shared/OwnerFilterBar";
import type { OwnerFilterValue } from "../../shared/OwnerFilterBar";
import { BottomSheet } from "../../shared/BottomSheet";
import { invalidateFinancial } from "../../shared/invalidations";
import { Badge, EmptyState, ErrorBanner, PageSkeleton, SegmentedTabs } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";

type AssetsTab = "holdings" | "monthly" | "compare";

const INVESTMENT_ACCOUNT_TYPES = new Set([
  "brokerage",
  "cma",
  "isa",
  "pension_savings",
  "irp",
  "dc_pension",
]);

const ACCOUNT_TYPE_KO: Record<string, string> = {
  checking: "입출금",
  savings: "예·적금",
  term_deposit: "정기예금",
  brokerage: "증권 위탁",
  cma: "증권·CMA",
  isa: "ISA",
  pension_savings: "개인연금",
  irp: "IRP",
  dc_pension: "퇴직연금(DC)",
  other: "기타 계좌",
};

const ASSET_CATEGORY_KO: Record<string, string> = {
  financial: "금융·계좌",
  real_estate: "부동산",
  deposit: "보증금·전세",
  loan: "대출·부채",
  other: "기타",
};

export function AssetsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as AssetsTab | null;
  const focusId = searchParams.get("focus");
  const tab: AssetsTab =
    rawTab && ["holdings", "monthly", "compare"].includes(rawTab) ? rawTab : "holdings";
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilterValue>("all");
  const { member } = useAuth();
  const { month } = useMonth();
  const { data: people } = useHouseholdPeople();

  const handleTabChange = (next: AssetsTab) => {
    setSearchParams(next === "holdings" ? {} : { tab: next }, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">자산·계좌</h1>
          <p className="text-xs text-[var(--text-muted)]">
            계좌·부동산·대출을 한곳에서 관리하고 월말 잔액을 빠르게 업데이트해요.
          </p>
        </div>
      </div>

      <SegmentedTabs
        value={tab}
        onChange={handleTabChange}
        items={[
          { id: "holdings", label: "보유 목록" },
          { id: "monthly", label: "월말 업데이트" },
          { id: "compare", label: "월간 비교" },
        ]}
      />

      <OwnerFilterBar
        people={people}
        value={ownerFilter}
        onChange={setOwnerFilter}
        currentMemberId={member?.member_id}
      />

      {tab === "holdings" && <HoldingsSection ownerFilter={ownerFilter} focusId={focusId} />}
      {tab === "monthly" && <MonthlyBatchSection month={month} ownerFilter={ownerFilter} />}
      {tab === "compare" && <LiveComparisonSection month={month} ownerFilter={ownerFilter} />}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 1. Holdings & Accounts Tab                                                 */
/* -------------------------------------------------------------------------- */

function HoldingsSection({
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
      apiCall(() =>
        apiClient.GET("/api/v1/accounts", {
          params: { query: { status: "active", limit: 200 } },
        }),
      ),
  });

  const assetsQuery = useQuery({
    queryKey: ["assets"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/assets", {
          params: { query: { status: "active", limit: 200 } },
        }),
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
        month={month}
        onClose={() => setSheetKind(null)}
        onCreated={() => {
          setSheetKind(null);
          void invalidateFinancial(qc, [["accounts"], ["assets"], ["asset-month"]]);
        }}
      />

      {/* Create Asset Sheet */}
      <CreateAssetSheet
        open={sheetKind === "asset"}
        month={month}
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

function CreateAccountSheet({
  open,
  month,
  onClose,
  onCreated,
}: {
  open: boolean;
  month: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [name, setName] = useState("");
  const [institution, setInstitution] = useState("");
  const [accountType, setAccountType] =
    useState<components["schemas"]["AccountCreate"]["account_type"]>("checking");
  const [ownerId, setOwnerId] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [initialBalance, setInitialBalance] = useState("");
  const [contributedKrw, setContributedKrw] = useState("");
  const [contributedAsOf, setContributedAsOf] = useState(() => todaySeoul());
  const [purpose, setPurpose] = useState("");
  const [excluded, setExcluded] = useState(false);

  const isInvestment = INVESTMENT_ACCOUNT_TYPES.has(accountType);
  const selectedPerson = people?.find((p) => p.id === ownerId);
  useEffect(() => {
    if (!open) {
      setAccountNumber("");
    }
  }, [open]);
  const selectedPersonId = selectedPerson?.id ?? "";
  const selectedPersonRelation = selectedPerson?.relation ?? null;
  useEffect(() => {
    if (selectedPersonId) {
      setExcluded(selectedPersonRelation === "parent");
    } else {
      setExcluded(false);
    }
  }, [selectedPersonId, selectedPersonRelation]);

  const mutation = useMutation({
    mutationFn: async () => {
      const cleanContrib = isInvestment ? sanitizeKrwInput(contributedKrw) : "";
      const created = await apiCall(() =>
        apiClient.POST("/api/v1/accounts", {
          body: {
            institution_name: institution.trim(),
            account_type: accountType,
            account_number: accountNumber.trim() || null,
            purpose: purpose.trim() || null,
            ...(cleanContrib !== ""
              ? {
                  contributed_krw: cleanContrib,
                  contributed_as_of: contributedAsOf || todaySeoul(),
                }
              : {}),
            asset: {
              name: name.trim(),
              kind: "asset",
              category: "financial",
              ownership_kind: ownerId ? "individual" : "joint",
              owner_member_id: ownerId || null,
              household_share: "1",
              amount_basis: "owned",
              inclusion_status: excluded ? "excluded" : "included",
              started_on: todaySeoul(),
            },
          },
        }),
      );
      const cleanBal = sanitizeKrwInput(initialBalance);
      let balanceSaved = false;
      if (cleanBal !== "") {
        try {
          const existingMonth = await apiClient.GET("/api/v1/asset-months/{month}", {
            params: { path: { month } },
          });
          const existingVersion = existingMonth.response.ok
            ? existingMonth.data?.version
            : undefined;
          await apiCall(() =>
            apiClient.PUT("/api/v1/asset-months/{month}/batch-values", {
              params: {
                path: { month },
                header: {
                  ...(existingVersion !== undefined ? { "If-Match": `"${existingVersion}"` } : {}),
                  "Idempotency-Key": newIdempotencyKey(),
                },
              },
              body: {
                items: [
                  { asset_id: created.asset_id, input_amount_krw: cleanBal, verify_carried: false },
                ],
                confirm: false,
              },
            }),
          );
          balanceSaved = true;
        } catch {
          balanceSaved = false;
        }
      }
      return { created, hadBalance: cleanBal !== "", balanceSaved };
    },
    onSuccess: ({ hadBalance, balanceSaved }) => {
      setName("");
      setInstitution("");
      setAccountNumber("");
      setInitialBalance("");
      setContributedKrw("");
      setPurpose("");
      toast(
        hadBalance && !balanceSaved
          ? "계좌는 등록했지만 마감된 월이라 잔액은 월말 업데이트에서 입력해 주세요."
          : "계좌를 등록했어요.",
      );
      onCreated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    mutation.mutate();
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="새 계좌 추가">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1">
          <label htmlFor="acc-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            계좌 이름 *
          </label>
          <input
            id="acc-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: 생활비 통장, 미국주식 위탁계좌"
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="acc-inst"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              금융기관 *
            </label>
            <input
              id="acc-inst"
              required
              value={institution}
              onChange={(e) => setInstitution(e.target.value)}
              placeholder="예: 국민은행, 토스증권"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="acc-type"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              계좌 종류
            </label>
            <select
              id="acc-type"
              value={accountType}
              onChange={(e) =>
                setAccountType(
                  e.target.value as components["schemas"]["AccountCreate"]["account_type"],
                )
              }
              className="sb-input"
            >
              {Object.entries(ACCOUNT_TYPE_KO).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="acc-owner" className="text-xs font-semibold text-[var(--text-secondary)]">
            소유자 (명의)
          </label>
          <OwnerSelect id="acc-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="acc-num" className="text-xs font-semibold text-[var(--text-secondary)]">
              계좌번호 (선택 · 암호화)
            </label>
            <input
              id="acc-num"
              inputMode="text"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value)}
              placeholder="예: 110-123-456789"
              className="sb-input font-mono tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="acc-bal" className="text-xs font-semibold text-[var(--text-secondary)]">
              현재 잔액 (원 · 선택)
            </label>
            <input
              id="acc-bal"
              inputMode="numeric"
              value={formatKrwInputDisplay(initialBalance)}
              onChange={(e) => setInitialBalance(sanitizeKrwInput(e.target.value))}
              placeholder="예: 5,000,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        {isInvestment && (
          <div className="grid grid-cols-2 gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3">
            <div className="space-y-1">
              <label
                htmlFor="acc-contrib"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                투자 원금 (납입 총액 · 선택)
              </label>
              <input
                id="acc-contrib"
                inputMode="numeric"
                value={formatKrwInputDisplay(contributedKrw)}
                onChange={(e) => setContributedKrw(sanitizeKrwInput(e.target.value))}
                placeholder="예: 10,000,000"
                className="sb-input text-right tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="acc-contrib-date"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                원금 기준일
              </label>
              <input
                id="acc-contrib-date"
                type="date"
                value={contributedAsOf}
                onChange={(e) => setContributedAsOf(e.target.value)}
                className="sb-input"
              />
            </div>
          </div>
        )}

        <div className="space-y-1">
          <label
            htmlFor="acc-purpose"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            용도 메모 (선택)
          </label>
          <input
            id="acc-purpose"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder="예: 공과금 자동이체"
            className="sb-input"
          />
        </div>

        <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={excluded}
            onChange={(e) => setExcluded(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span>우리 집 순자산 합계에서 제외 (별도 관리 · 부모님 명의 기본값)</span>
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "계좌 저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function CreateAssetSheet({
  open,
  month,
  onClose,
  onCreated,
}: {
  open: boolean;
  month: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"asset" | "liability">("asset");
  const [category, setCategory] =
    useState<components["schemas"]["AssetCreate"]["category"]>("real_estate");
  const [ownerId, setOwnerId] = useState("");
  const [initialBalance, setInitialBalance] = useState("");
  const [excluded, setExcluded] = useState(false);
  const [note, setNote] = useState("");

  const selectedPerson = people?.find((p) => p.id === ownerId);
  useEffect(() => {
    if (selectedPerson) setExcluded(selectedPerson.relation === "parent");
    else setExcluded(false);
  }, [selectedPerson]);

  const mutation = useMutation({
    mutationFn: async () => {
      const created = await apiCall(() =>
        apiClient.POST("/api/v1/assets", {
          body: {
            name: name.trim(),
            kind,
            category: kind === "liability" ? "loan" : category,
            ownership_kind: ownerId ? "individual" : "joint",
            owner_member_id: ownerId || null,
            household_share: "1",
            amount_basis: "owned",
            inclusion_status: excluded ? "excluded" : "included",
            started_on: todaySeoul(),
            note: note.trim() || null,
          },
        }),
      );
      const cleanBal = sanitizeKrwInput(initialBalance);
      let balanceSaved = false;
      if (cleanBal !== "") {
        try {
          const existingMonth = await apiClient.GET("/api/v1/asset-months/{month}", {
            params: { path: { month } },
          });
          const existingVersion = existingMonth.response.ok
            ? existingMonth.data?.version
            : undefined;
          await apiCall(() =>
            apiClient.PUT("/api/v1/asset-months/{month}/batch-values", {
              params: {
                path: { month },
                header: {
                  ...(existingVersion !== undefined ? { "If-Match": `"${existingVersion}"` } : {}),
                  "Idempotency-Key": newIdempotencyKey(),
                },
              },
              body: {
                items: [
                  { asset_id: created.id, input_amount_krw: cleanBal, verify_carried: false },
                ],
                confirm: false,
              },
            }),
          );
          balanceSaved = true;
        } catch {
          balanceSaved = false;
        }
      }
      return { hadBalance: cleanBal !== "", balanceSaved };
    },
    onSuccess: ({ hadBalance, balanceSaved }) => {
      setName("");
      setInitialBalance("");
      setNote("");
      toast(
        hadBalance && !balanceSaved
          ? "항목은 등록했지만 마감된 월이라 금액은 월말 업데이트에서 입력해 주세요."
          : "항목을 등록했어요.",
      );
      onCreated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet open={open} onClose={onClose} title="부동산·대출·기타 자산 추가">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setKind("asset")}
            className={`rounded-xl py-2.5 text-sm font-semibold ${
              kind === "asset"
                ? "bg-[var(--accent)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]"
            }`}
          >
            자산
          </button>
          <button
            type="button"
            onClick={() => setKind("liability")}
            className={`rounded-xl py-2.5 text-sm font-semibold ${
              kind === "liability"
                ? "bg-[var(--danger)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]"
            }`}
          >
            부채·대출
          </button>
        </div>

        <div className="space-y-1">
          <label htmlFor="ast-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            이름 *
          </label>
          <input
            id="ast-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === "liability" ? "예: 주택담보대출" : "예: 전세 보증금, 자가 아파트"}
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          {kind === "asset" ? (
            <div className="space-y-1">
              <label
                htmlFor="ast-cat"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                분류
              </label>
              <select
                id="ast-cat"
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as components["schemas"]["AssetCreate"]["category"])
                }
                className="sb-input"
              >
                <option value="real_estate">부동산</option>
                <option value="deposit">보증금·전세</option>
                <option value="financial">금융·현금</option>
                <option value="other">기타</option>
              </select>
            </div>
          ) : (
            <div className="space-y-1">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">분류</span>
              <div className="sb-input flex items-center text-[var(--text-muted)]">대출·부채</div>
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="ast-bal" className="text-xs font-semibold text-[var(--text-secondary)]">
              현재 금액 (원 · 선택)
            </label>
            <input
              id="ast-bal"
              inputMode="numeric"
              value={formatKrwInputDisplay(initialBalance)}
              onChange={(e) => setInitialBalance(sanitizeKrwInput(e.target.value))}
              placeholder={kind === "liability" ? "예: 200,000,000" : "예: 500,000,000"}
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="ast-owner" className="text-xs font-semibold text-[var(--text-secondary)]">
            소유자 (명의)
          </label>
          <OwnerSelect id="ast-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </div>

        <div className="space-y-1">
          <label htmlFor="ast-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="ast-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="만기일, 금리 등 참고 사항"
            className="sb-input"
          />
        </div>

        <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={excluded}
            onChange={(e) => setExcluded(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span>우리 집 순자산 합계에서 제외 (별도 관리)</span>
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditAccountSheet({
  target,
  onClose,
  onSaved,
}: {
  target: {
    account: components["schemas"]["AccountResponse"];
    focusNumber?: boolean;
  } | null;
  onClose: () => void;
  onSaved: (accountId?: string) => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const acc = target?.account ?? null;

  const [name, setName] = useState("");
  const [institution, setInstitution] = useState("");
  const [accountType, setAccountType] =
    useState<components["schemas"]["AccountCreate"]["account_type"]>("checking");
  const [ownerId, setOwnerId] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [clearNumber, setClearNumber] = useState(false);
  const [contributedKrw, setContributedKrw] = useState("");
  const [contributedAsOf, setContributedAsOf] = useState("");
  const [purpose, setPurpose] = useState("");
  const [excluded, setExcluded] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"delete" | "archive" | null>(null);
  const [archiveLinkInfo, setArchiveLinkInfo] = useState<{
    count: number;
    usageDigest: string | null;
    requiresConfirmation: boolean;
  } | null>(null);
  const latestAccountVersionRef = useRef<number | null>(null);
  const qc = useQueryClient();

  const numberInputRef = useRef<HTMLInputElement>(null);
  const isInvestment = INVESTMENT_ACCOUNT_TYPES.has(accountType);

  useEffect(() => {
    if (!acc) return;
    setName(acc.asset.name);
    setInstitution(acc.institution_name);
    setAccountType(acc.account_type);
    setOwnerId(acc.asset.owner_member_id ?? "");
    setAccountNumber("");
    setClearNumber(false);
    setContributedKrw(acc.contributed_krw ?? "");
    setContributedAsOf(acc.contributed_as_of ?? todaySeoul());
    setPurpose(acc.purpose ?? "");
    setExcluded(acc.asset.inclusion_status === "excluded");
    setConfirmAction(null);
    setArchiveLinkInfo(null);
    latestAccountVersionRef.current = acc.version;
    if (target?.focusNumber) {
      queueMicrotask(() => numberInputRef.current?.focus());
    }
  }, [acc, target?.focusNumber]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!acc) return false;
      const trimmedInst = institution.trim();
      const trimmedPurpose = purpose.trim() || null;
      const trimmedNum = accountNumber.trim();
      const trimmedName = name.trim();
      const nextOwnershipKind: "individual" | "joint" = ownerId ? "individual" : "joint";
      const nextOwnerId = ownerId || null;
      const nextInclusion: "included" | "excluded" = excluded ? "excluded" : "included";
      const cleanContrib = isInvestment ? sanitizeKrwInput(contributedKrw) : "";
      const nextContrib = cleanContrib !== "" ? cleanContrib : null;
      const nextContribDate = nextContrib ? contributedAsOf || todaySeoul() : null;

      const accountPatch: components["schemas"]["AccountPatch"] = {};
      if (trimmedInst !== acc.institution_name) accountPatch.institution_name = trimmedInst;
      if (accountType !== acc.account_type) accountPatch.account_type = accountType;
      if (trimmedPurpose !== (acc.purpose ?? null)) accountPatch.purpose = trimmedPurpose;
      if (nextContrib !== (acc.contributed_krw ?? null)) {
        accountPatch.contributed_krw = nextContrib;
        accountPatch.contributed_as_of = nextContribDate;
      } else if (nextContrib && nextContribDate !== (acc.contributed_as_of ?? null)) {
        accountPatch.contributed_as_of = nextContribDate;
      }
      if (clearNumber) {
        accountPatch.account_number = null;
      } else if (trimmedNum) {
        accountPatch.account_number = trimmedNum;
      }

      const assetChanged =
        trimmedName !== acc.asset.name ||
        nextOwnershipKind !== acc.asset.ownership_kind ||
        nextOwnerId !== (acc.asset.owner_member_id ?? null) ||
        nextInclusion !== acc.asset.inclusion_status;

      const accountChanged = Object.keys(accountPatch).length > 0;
      if (!accountChanged && !assetChanged) {
        return false;
      }

      // IMPORTANT: Patch account BEFORE asset because PATCH /api/v1/assets bumps account.version
      // server-side whenever the asset changes, whereas PATCH /api/v1/accounts leaves asset.version intact.
      if (accountChanged) {
        const currentAccVersion = latestAccountVersionRef.current ?? acc.version;
        const updatedAcc = await apiCall(() =>
          apiClient.PATCH("/api/v1/accounts/{account_id}", {
            params: {
              path: { account_id: acc.id },
              header: { "If-Match": `"${currentAccVersion}"` },
            },
            body: accountPatch,
          }),
        );
        latestAccountVersionRef.current = updatedAcc.version;
        void qc.invalidateQueries({ queryKey: ["accounts"] });
      }

      if (assetChanged) {
        const assetPatch: components["schemas"]["AssetPatch"] = {
          name: trimmedName,
          ownership_kind: nextOwnershipKind,
          owner_member_id: nextOwnerId,
          inclusion_status: nextInclusion,
          closure_ack: false,
        };
        await apiCall(() =>
          apiClient.PATCH("/api/v1/assets/{asset_id}", {
            params: {
              path: { asset_id: acc.asset.id },
              header: { "If-Match": `"${acc.asset.version}"` },
            },
            body: assetPatch,
          }),
        );
      }
      return true;
    },
    onSuccess: (changed) => {
      toast(changed ? "계좌 정보를 저장했어요." : "변경된 내용이 없어요.");
      onSaved(acc?.id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!acc) return;
      await apiCall(() =>
        apiClient.DELETE("/api/v1/accounts/{account_id}", {
          params: {
            path: { account_id: acc.id },
            header: { "If-Match": `"${latestAccountVersionRef.current ?? acc.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("계좌를 삭제했어요.");
      onSaved(acc?.id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const prepareArchive = async () => {
    if (!acc) return;
    setConfirmAction("archive");
    try {
      const links = await apiCall(() =>
        apiClient.GET("/api/v1/accounts/{resource_id}/payment-links", {
          params: { path: { resource_id: acc.id }, query: { as_of_date: todaySeoul() } },
        }),
      );
      const count =
        (links.rules?.items?.length ?? 0) +
        (links.obligations?.items?.length ?? 0) +
        (links.cards?.items?.filter((c) => c.active_for_closure).length ?? 0);
      setArchiveLinkInfo({
        count,
        usageDigest: links.usage_digest,
        requiresConfirmation: links.requires_confirmation,
      });
    } catch {
      setArchiveLinkInfo({ count: 0, usageDigest: null, requiresConfirmation: false });
    }
  };

  const archiveMutation = useMutation({
    mutationFn: async () => {
      if (!acc) return;
      const endedOn = todaySeoul();
      let closureAck = archiveLinkInfo?.requiresConfirmation ?? false;
      let usageDigest = archiveLinkInfo?.usageDigest ?? null;
      if (!archiveLinkInfo) {
        try {
          const links = await apiCall(() =>
            apiClient.GET("/api/v1/accounts/{resource_id}/payment-links", {
              params: { path: { resource_id: acc.id }, query: { as_of_date: endedOn } },
            }),
          );
          if (links.requires_confirmation) {
            closureAck = true;
            usageDigest = links.usage_digest;
          }
        } catch {
          // Proceed with default closure_ack=false if lookup fails.
        }
      }
      await apiCall(() =>
        apiClient.POST("/api/v1/assets/{asset_id}/archive", {
          params: {
            path: { asset_id: acc.asset.id },
            header: { "If-Match": `"${acc.asset.version}"` },
          },
          body: {
            ended_on: endedOn,
            closure_ack: closureAck,
            ...(usageDigest ? { usage_digest: usageDigest } : {}),
          },
        }),
      );
    },
    onSuccess: () => {
      toast("계좌를 사용 종료(보관) 처리했어요.");
      onSaved(acc?.id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!acc) return null;

  return (
    <BottomSheet
      open={Boolean(acc)}
      onClose={onClose}
      title="계좌 정보 수정"
      subtitle={`${acc.institution_name} · ${acc.asset.name}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="eacc-num" className="text-xs font-semibold text-[var(--text-secondary)]">
            계좌번호{" "}
            {acc.has_number ? "(새 번호 입력 시 교체 · 암호화)" : "(추가 · 서버 암호화 저장)"}
          </label>
          <input
            ref={numberInputRef}
            id="eacc-num"
            inputMode="text"
            disabled={clearNumber}
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value)}
            placeholder={
              acc.has_number
                ? `현재: ${acc.masked_number ?? "저장됨"} (비워두면 유지)`
                : "예: 110-123-456789"
            }
            className="sb-input font-mono tabular-nums"
          />
          {acc.has_number && (
            <label className="mt-1 flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <input
                type="checkbox"
                checked={clearNumber}
                onChange={(e) => {
                  setClearNumber(e.target.checked);
                  if (e.target.checked) setAccountNumber("");
                }}
                className="h-3.5 w-3.5 accent-[var(--danger)]"
              />
              <span>저장된 계좌번호 지우기</span>
            </label>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="eacc-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            계좌 이름 *
          </label>
          <input
            id="eacc-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="eacc-inst"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              금융기관 *
            </label>
            <input
              id="eacc-inst"
              required
              value={institution}
              onChange={(e) => setInstitution(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="eacc-type"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              계좌 종류
            </label>
            <select
              id="eacc-type"
              value={accountType}
              onChange={(e) =>
                setAccountType(
                  e.target.value as components["schemas"]["AccountCreate"]["account_type"],
                )
              }
              className="sb-input"
            >
              {Object.entries(ACCOUNT_TYPE_KO).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="eacc-owner"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            소유자 (명의)
          </label>
          <OwnerSelect id="eacc-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </div>

        {isInvestment && (
          <div className="grid grid-cols-2 gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3">
            <div className="space-y-1">
              <label
                htmlFor="eacc-contrib"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                투자 원금 (납입 총액)
              </label>
              <input
                id="eacc-contrib"
                inputMode="numeric"
                value={formatKrwInputDisplay(contributedKrw)}
                onChange={(e) => setContributedKrw(sanitizeKrwInput(e.target.value))}
                placeholder="비워두면 수익률 미계산"
                className="sb-input text-right tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="eacc-contrib-date"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                원금 기준일
              </label>
              <input
                id="eacc-contrib-date"
                type="date"
                value={contributedAsOf}
                onChange={(e) => setContributedAsOf(e.target.value)}
                className="sb-input"
              />
            </div>
          </div>
        )}

        <div className="space-y-1">
          <label
            htmlFor="eacc-purpose"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            용도 메모 (선택)
          </label>
          <input
            id="eacc-purpose"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder="예: 공과금 자동이체"
            className="sb-input"
          />
        </div>

        <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={excluded}
            onChange={(e) => setExcluded(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span>우리 집 순자산 합계에서 제외 (별도 관리)</span>
        </label>

        <div className="flex items-center justify-between gap-2 pt-2">
          <div className="flex items-center gap-1.5">
            {confirmAction === "delete" ? (
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate()}
                className="sb-btn-danger !min-h-9 !px-3 text-xs"
              >
                {deleteMutation.isPending ? "삭제 중..." : "정말 삭제"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmAction("delete")}
                className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" /> 삭제
              </button>
            )}
            {confirmAction === "archive" ? (
              <button
                type="button"
                disabled={archiveMutation.isPending}
                onClick={() => archiveMutation.mutate()}
                className="sb-btn-secondary !min-h-9 !px-3 text-xs text-[var(--warning)]"
              >
                {archiveMutation.isPending
                  ? "처리 중..."
                  : archiveLinkInfo && archiveLinkInfo.count > 0
                    ? `연결 ${archiveLinkInfo.count}건 확인 · 보관`
                    : "사용 종료 확인"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void prepareArchive()}
                className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--text-muted)]"
              >
                <Archive className="h-3.5 w-3.5" /> 사용 종료
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={saveMutation.isPending} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditAssetSheet({
  asset,
  onClose,
  onSaved,
}: {
  asset: components["schemas"]["AssetResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"asset" | "liability">("asset");
  const [category, setCategory] =
    useState<components["schemas"]["AssetCreate"]["category"]>("real_estate");
  const [ownerId, setOwnerId] = useState("");
  const [excluded, setExcluded] = useState(false);
  const [note, setNote] = useState("");
  const [confirmAction, setConfirmAction] = useState<"delete" | "archive" | null>(null);

  useEffect(() => {
    if (!asset) return;
    setName(asset.name);
    setKind(asset.kind);
    setCategory(asset.category);
    setOwnerId(asset.owner_member_id ?? "");
    setExcluded(asset.inclusion_status === "excluded");
    setNote(asset.note ?? "");
    setConfirmAction(null);
  }, [asset]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!asset) return;
      await apiCall(() =>
        apiClient.PATCH("/api/v1/assets/{asset_id}", {
          params: {
            path: { asset_id: asset.id },
            header: { "If-Match": `"${asset.version}"` },
          },
          body: {
            name: name.trim(),
            kind,
            category: kind === "liability" ? "loan" : category,
            ownership_kind: ownerId ? "individual" : "joint",
            owner_member_id: ownerId || null,
            inclusion_status: excluded ? "excluded" : "included",
            note: note.trim() || null,
            closure_ack: false,
          },
        }),
      );
    },
    onSuccess: () => {
      toast("자산 정보를 저장했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!asset) return;
      await apiCall(() =>
        apiClient.DELETE("/api/v1/assets/{asset_id}", {
          params: {
            path: { asset_id: asset.id },
            header: { "If-Match": `"${asset.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("항목을 삭제했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const archiveMutation = useMutation({
    mutationFn: async () => {
      if (!asset) return;
      await apiCall(() =>
        apiClient.POST("/api/v1/assets/{asset_id}/archive", {
          params: {
            path: { asset_id: asset.id },
            header: { "If-Match": `"${asset.version}"` },
          },
          body: { ended_on: todaySeoul(), closure_ack: false },
        }),
      );
    },
    onSuccess: () => {
      toast("항목을 사용 종료(보관) 처리했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!asset) return null;

  return (
    <BottomSheet open={Boolean(asset)} onClose={onClose} title="자산·부채 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setKind("asset")}
            className={`rounded-xl py-2.5 text-sm font-semibold ${
              kind === "asset"
                ? "bg-[var(--accent)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]"
            }`}
          >
            자산
          </button>
          <button
            type="button"
            onClick={() => setKind("liability")}
            className={`rounded-xl py-2.5 text-sm font-semibold ${
              kind === "liability"
                ? "bg-[var(--danger)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]"
            }`}
          >
            부채·대출
          </button>
        </div>

        <div className="space-y-1">
          <label htmlFor="east-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            이름 *
          </label>
          <input
            id="east-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </div>

        {kind === "asset" && (
          <div className="space-y-1">
            <label
              htmlFor="east-cat"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              분류
            </label>
            <select
              id="east-cat"
              value={category}
              onChange={(e) =>
                setCategory(e.target.value as components["schemas"]["AssetCreate"]["category"])
              }
              className="sb-input"
            >
              <option value="real_estate">부동산</option>
              <option value="deposit">보증금·전세</option>
              <option value="financial">금융·현금</option>
              <option value="other">기타</option>
            </select>
          </div>
        )}

        <div className="space-y-1">
          <label
            htmlFor="east-owner"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            소유자 (명의)
          </label>
          <OwnerSelect id="east-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </div>

        <div className="space-y-1">
          <label htmlFor="east-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="east-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </div>

        <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={excluded}
            onChange={(e) => setExcluded(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span>우리 집 순자산 합계에서 제외 (별도 관리)</span>
        </label>

        <div className="flex items-center justify-between gap-2 pt-2">
          <div className="flex items-center gap-1.5">
            {confirmAction === "delete" ? (
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate()}
                className="sb-btn-danger !min-h-9 !px-3 text-xs"
              >
                {deleteMutation.isPending ? "삭제 중..." : "정말 삭제"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmAction("delete")}
                className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" /> 삭제
              </button>
            )}
            {confirmAction === "archive" ? (
              <button
                type="button"
                disabled={archiveMutation.isPending}
                onClick={() => archiveMutation.mutate()}
                className="sb-btn-secondary !min-h-9 !px-3 text-xs text-[var(--warning)]"
              >
                {archiveMutation.isPending ? "처리 중..." : "사용 종료 확인"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmAction("archive")}
                className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--text-muted)]"
              >
                <Archive className="h-3.5 w-3.5" /> 사용 종료
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={saveMutation.isPending} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Inline Batch Monthly Balance Update Tab                                 */
/* -------------------------------------------------------------------------- */

function MonthlyBatchSection({
  month,
  ownerFilter,
}: {
  month: string;
  ownerFilter: OwnerFilterValue;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const prevMonth = shiftMonth(month, -1);

  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [verifiedCarried, setVerifiedCarried] = useState<Record<string, boolean>>({});

  // Reset local edits when switching month
  useEffect(() => {
    setDraftValues({});
    setVerifiedCarried({});
  }, [month]);

  const monthQuery = useQuery({
    queryKey: ["asset-month", month],
    queryFn: async () => {
      try {
        return await apiCall(() =>
          apiClient.GET("/api/v1/asset-months/{month}", {
            params: { path: { month }, query: { limit: 200 } },
          }),
        );
      } catch (err) {
        const apiErr = err as { code?: string; status?: number };
        if (apiErr.status === 404 || apiErr.code === "MONTH_NOT_FOUND") {
          return null;
        }
        throw err;
      }
    },
  });

  const prevMonthQuery = useQuery({
    queryKey: ["asset-month", prevMonth],
    queryFn: async () => {
      try {
        return await apiCall(() =>
          apiClient.GET("/api/v1/asset-months/{month}", {
            params: { path: { month: prevMonth }, query: { limit: 200 } },
          }),
        );
      } catch {
        return null;
      }
    },
  });

  const assetsQuery = useQuery({
    queryKey: ["assets"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/assets", {
          params: { query: { status: "active", limit: 200 } },
        }),
      ),
  });

  const prevByAssetId = useMemo(() => {
    const map = new Map<string, string>();
    for (const v of prevMonthQuery.data?.values ?? []) {
      if (v.input_amount_krw !== null && v.input_amount_krw !== undefined) {
        map.set(v.asset_id, v.input_amount_krw);
      }
    }
    return map;
  }, [prevMonthQuery.data]);

  const rows = useMemo(() => {
    const monthVals = new Map((monthQuery.data?.values ?? []).map((v) => [v.asset_id, v]));
    const activeAssets = assetsQuery.data?.items ?? [];
    const list = activeAssets
      .filter((a) => ownerMatches(ownerFilter, a.owner_member_id, a.ownership_kind))
      .map((a) => {
        const mv = monthVals.get(a.id);
        return {
          assetId: a.id,
          name: a.name,
          kind: a.kind,
          category: a.category,
          ownerId: a.owner_member_id,
          ownershipKind: a.ownership_kind,
          inclusionStatus: a.inclusion_status,
          savedAmount: mv?.input_amount_krw ?? null,
          prevAmount: prevByAssetId.get(a.id) ?? null,
          verificationState: mv?.verification_state ?? "missing",
        };
      });
    return list;
  }, [monthQuery.data, assetsQuery.data, ownerFilter, prevByAssetId]);

  const dirtyCount = new Set([...Object.keys(draftValues), ...Object.keys(verifiedCarried)]).size;

  const allRowsMap = useMemo(() => {
    const monthVals = new Map((monthQuery.data?.values ?? []).map((v) => [v.asset_id, v]));
    const map = new Map<string, { savedAmount: string | null }>();
    for (const a of assetsQuery.data?.items ?? []) {
      const mv = monthVals.get(a.id);
      map.set(a.id, { savedAmount: mv?.input_amount_krw ?? null });
    }
    return map;
  }, [monthQuery.data, assetsQuery.data]);

  const batchMutation = useMutation({
    mutationFn: async (confirmAfter: boolean) => {
      const items: components["schemas"]["MonthBatchValueItem"][] = [];
      const seen = new Set<string>();
      for (const [assetId, raw] of Object.entries(draftValues)) {
        seen.add(assetId);
        const clean = sanitizeKrwInput(raw);
        const saved = allRowsMap.get(assetId)?.savedAmount ?? null;
        if (clean !== "") {
          items.push({ asset_id: assetId, input_amount_krw: clean, verify_carried: false });
        } else if (saved !== null) {
          items.push({ asset_id: assetId, input_amount_krw: null, verify_carried: false });
        }
      }
      for (const [assetId, carry] of Object.entries(verifiedCarried)) {
        if (carry && !seen.has(assetId)) {
          const prev = prevByAssetId.get(assetId);
          if (prev !== undefined) {
            items.push({ asset_id: assetId, input_amount_krw: prev, verify_carried: false });
          } else {
            items.push({ asset_id: assetId, verify_carried: true });
          }
        }
      }
      if (items.length === 0 && confirmAfter) {
        let revId = monthQuery.data?.revision_id;
        let revVersion = monthQuery.data?.version;
        if (!revId || revVersion === undefined) {
          const created = await apiCall(() =>
            apiClient.POST("/api/v1/asset-months/{month}/draft", {
              params: {
                path: { month },
                header: { "Idempotency-Key": newIdempotencyKey() },
              },
              body: { copy_previous: false },
            }),
          );
          revId = created.revision_id;
          revVersion = created.version;
        }
        return apiCall(() =>
          apiClient.POST("/api/v1/asset-months/{month}/confirm", {
            params: {
              path: { month },
              header: {
                "If-Match": `"${revVersion}"`,
                "Idempotency-Key": newIdempotencyKey(),
              },
            },
            body: {
              revision_id: revId,
              acknowledge_non_month_end_dates: true,
              acknowledge_scope_change: true,
            },
          }),
        );
      }
      return apiCall(() =>
        apiClient.PUT("/api/v1/asset-months/{month}/batch-values", {
          params: {
            path: { month },
            header: {
              ...(monthQuery.data ? { "If-Match": `"${monthQuery.data.version}"` } : {}),
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            items,
            confirm: confirmAfter,
          },
        }),
      );
    },
    onSuccess: (_data, confirmAfter) => {
      setDraftValues({});
      setVerifiedCarried({});
      void invalidateFinancial(qc, [["asset-month", month]]);
      toast(
        confirmAfter ? `${formatMonthKo(month)}을 마감 저장했어요.` : "변경사항을 일괄 저장했어요.",
      );
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const reopenMutation = useMutation({
    mutationFn: async () => {
      const m = monthQuery.data;
      if (!m) return;
      return apiCall(() =>
        apiClient.POST("/api/v1/asset-months/{month}/reopen", {
          params: {
            path: { month },
            header: { "If-Match": `"${m.version}"`, "Idempotency-Key": newIdempotencyKey() },
          },
          body: { revision_id: m.revision_id, reason: "월말 잔액 수정" },
        }),
      );
    },
    onSuccess: () => {
      void invalidateFinancial(qc, [["asset-month", month]]);
      toast("마감을 열었어요. 이제 금액을 수정할 수 있어요.");
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (monthQuery.isLoading || assetsQuery.isLoading) return <PageSkeleton />;

  // Live preview of net worth
  let previewAssets = 0n;
  let previewLiabilities = 0n;
  for (const r of rows) {
    if (r.inclusionStatus === "excluded") continue;
    const effective =
      draftValues[r.assetId] !== undefined
        ? draftValues[r.assetId]
        : verifiedCarried[r.assetId] && r.prevAmount
          ? r.prevAmount
          : r.savedAmount;
    if (effective !== null && effective !== "") {
      const amt = parseKrwBigInt(effective);
      if (r.kind === "liability") previewLiabilities += amt;
      else previewAssets += amt;
    }
  }

  const isConfirmed = monthQuery.data?.state === "confirmed";

  return (
    <div className="space-y-4">
      <div className="sb-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-[var(--text)]">
              {formatMonthKo(month)} 잔액 일괄 입력
            </h2>
            <Badge tone={isConfirmed ? "positive" : "accent"}>
              {isConfirmed ? "마감됨" : "작성 중"}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            바뀐 항목만 숫자를 고치거나 &ldquo;전월 유지&rdquo;를 누르고 한 번에 저장하세요.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="text-right">
            <p className="text-[11px] text-[var(--text-muted)]">실시간 예상 순자산</p>
            <p className="text-lg font-extrabold text-[var(--text)] tabular-nums">
              {formatKrw((previewAssets - previewLiabilities).toString())}
            </p>
          </div>
          {isConfirmed && (
            <button
              type="button"
              disabled={reopenMutation.isPending}
              onClick={() => reopenMutation.mutate()}
              className="sb-btn-secondary !min-h-9 text-xs"
            >
              <Unlock className="h-3.5 w-3.5" />
              마감 열기
            </button>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={<Wallet className="h-6 w-6" />}
          title="업데이트할 자산·계좌가 없어요"
          description="보유 목록 탭에서 계좌나 자산을 먼저 추가해 주세요."
        />
      ) : (
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {rows.map((row) => {
            const currentVal =
              draftValues[row.assetId] !== undefined
                ? draftValues[row.assetId]
                : verifiedCarried[row.assetId] && row.prevAmount !== null
                  ? row.prevAmount
                  : (row.savedAmount ?? "");

            return (
              <div
                key={row.assetId}
                className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-bold text-[var(--text)]">
                      {row.name}
                    </span>
                    <Badge tone={row.kind === "liability" ? "danger" : "neutral"}>
                      {personLabel(people, row.ownerId, row.ownershipKind)}
                    </Badge>
                    {row.inclusionStatus === "excluded" && <Badge tone="warning">별도</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)] tabular-nums">
                    전월 ({prevMonth}):{" "}
                    {row.prevAmount !== null ? formatKrw(row.prevAmount) : "기록 없음"}
                  </p>
                </div>

                <div className="flex items-center gap-2 sm:w-80">
                  <div className="relative flex-1">
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={`${row.name} 금액 (원)`}
                      value={formatKrwInputDisplay(currentVal ?? "")}
                      onChange={(e) => {
                        const clean = sanitizeKrwInput(e.target.value);
                        setDraftValues((prev) => ({ ...prev, [row.assetId]: clean }));
                        setVerifiedCarried((prev) => {
                          if (!prev[row.assetId]) return prev;
                          const next = { ...prev };
                          delete next[row.assetId];
                          return next;
                        });
                      }}
                      placeholder="금액 입력"
                      className="sb-input pr-8 text-right font-semibold tabular-nums"
                    />
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)]">
                      원
                    </span>
                  </div>

                  {row.prevAmount !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftValues((prev) => ({ ...prev, [row.assetId]: row.prevAmount! }));
                        setVerifiedCarried((prev) => ({ ...prev, [row.assetId]: true }));
                      }}
                      className={`shrink-0 rounded-xl border px-2.5 py-2 text-xs font-semibold transition-colors ${
                        verifiedCarried[row.assetId]
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                          : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                      }`}
                    >
                      전월 유지
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Sticky Save Action Bar */}
      <div className="sticky bottom-20 z-20 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/95 p-3.5 shadow-lg backdrop-blur-md lg:bottom-4">
        <span className="text-xs font-medium text-[var(--text-secondary)]">
          {dirtyCount > 0
            ? `${dirtyCount}건 변경됨`
            : "수정할 금액을 입력하면 바로 저장할 수 있어요."}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={batchMutation.isPending || dirtyCount === 0}
            onClick={() => batchMutation.mutate(false)}
            className="sb-btn-primary !min-h-10 text-xs"
          >
            <Check className="h-4 w-4" />
            {batchMutation.isPending ? "저장 중..." : "변경사항 일괄 저장"}
          </button>
          {!isConfirmed && (
            <button
              type="button"
              disabled={batchMutation.isPending}
              onClick={() => batchMutation.mutate(true)}
              className="sb-btn-secondary !min-h-10 text-xs"
            >
              <Lock className="h-3.5 w-3.5" />이 달 마감
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Unconfirmed Live Month-to-Month Comparison Tab                          */
/* -------------------------------------------------------------------------- */

function LiveComparisonSection({
  month,
  ownerFilter,
}: {
  month: string;
  ownerFilter: OwnerFilterValue;
}) {
  const [fromMonth, setFromMonth] = useState(() => shiftMonth(month, -1));
  const [toMonth, setToMonth] = useState(() => month);
  const { data: people } = useHouseholdPeople();

  useEffect(() => {
    setToMonth(month);
    setFromMonth(shiftMonth(month, -1));
  }, [month]);

  const validRange = Boolean(fromMonth && toMonth && fromMonth < toMonth);
  const query = useQuery({
    queryKey: ["comparison", fromMonth, toMonth, ownerFilter],
    enabled: validRange,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/household-comparison", {
          params: {
            query: {
              from: fromMonth,
              to: toMonth,
              ...(ownerFilter === "joint"
                ? { ownership_kind: "joint" as const }
                : ownerFilter !== "all"
                  ? { owner_member_id: ownerFilter }
                  : {}),
            },
          },
        }),
      ),
  });

  const data = query.data;
  const items = (data?.items ?? []).filter((it) =>
    ownerMatches(ownerFilter, it.owner_member_id, it.ownership_kind),
  );
  const deltaBig = parseKrwBigInt(data?.net_delta_krw);

  return (
    <div className="space-y-4">
      <div className="sb-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="h-4.5 w-4.5 text-[var(--accent)]" />
            <h2 className="text-base font-bold text-[var(--text)]">실시간 월간 순자산 비교</h2>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <input
              type="month"
              aria-label="비교 시작 월"
              value={fromMonth}
              onChange={(e) => setFromMonth(e.target.value)}
              className="sb-input !min-h-9 !w-auto !py-1 text-xs"
            />
            <span className="text-[var(--text-muted)]">→</span>
            <input
              type="month"
              aria-label="비교 기준 월"
              value={toMonth}
              onChange={(e) => setToMonth(e.target.value)}
              className="sb-input !min-h-9 !w-auto !py-1 text-xs"
            />
          </div>
        </div>

        {!validRange && (
          <ErrorBanner message="비교 시작 월은 기준 월보다 이전 달로 선택해 주세요." />
        )}
        {validRange && query.isLoading && <PageSkeleton />}
        {validRange && query.isError && (
          <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
        )}

        {validRange && data && (
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sb-card-subtle p-3.5">
              <p className="text-xs text-[var(--text-muted)]">
                {formatMonthKo(data.from_month)} {!data.from_confirmed && "(작성 중)"}
              </p>
              <p className="mt-1 text-lg font-extrabold text-[var(--text)] tabular-nums">
                {data.from_net_assets_krw !== null
                  ? formatKrw(data.from_net_assets_krw)
                  : "기록 없음"}
              </p>
            </div>
            <div className="sb-card-subtle p-3.5">
              <p className="text-xs text-[var(--text-muted)]">
                {formatMonthKo(data.to_month)} {!data.to_confirmed && "(작성 중)"}
              </p>
              <p className="mt-1 text-lg font-extrabold text-[var(--text)] tabular-nums">
                {data.to_net_assets_krw !== null ? formatKrw(data.to_net_assets_krw) : "기록 없음"}
              </p>
            </div>
            <div className="sb-card-subtle p-3.5">
              <p className="text-xs text-[var(--text-muted)]">순자산 증감</p>
              <p
                className={`mt-1 text-lg font-extrabold tabular-nums ${
                  deltaBig > 0n
                    ? "text-[var(--positive)]"
                    : deltaBig < 0n
                      ? "text-[var(--danger)]"
                      : "text-[var(--text)]"
                }`}
              >
                {data.net_delta_krw !== null ? formatKrwSigned(data.net_delta_krw) : "—"}
                {data.change_percent ? ` (${data.change_percent}%)` : ""}
              </p>
            </div>
          </div>
        )}
      </div>

      {validRange && data && (
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {items.length === 0 ? (
            <div className="p-8 text-center text-sm text-[var(--text-muted)]">
              비교할 항목이 없어요.
            </div>
          ) : (
            items.map((item) => {
              const d = parseKrwBigInt(item.net_assets_delta_krw);
              return (
                <div
                  key={item.asset_id}
                  className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-semibold text-[var(--text)]">{item.name}</span>
                      <Badge tone="neutral">
                        {personLabel(people, item.owner_member_id, item.ownership_kind)}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--text-muted)] tabular-nums">
                      {formatKrw(item.from_amount_krw)} → {formatKrw(item.to_amount_krw)}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 font-bold tabular-nums ${
                      d > 0n
                        ? "text-[var(--positive)]"
                        : d < 0n
                          ? "text-[var(--danger)]"
                          : "text-[var(--text-muted)]"
                    }`}
                  >
                    {formatKrwSigned(item.net_assets_delta_krw)}
                  </span>
                </div>
              );
            })
          )}
        </div>
      )}

      <div className="flex justify-end">
        <button type="button" onClick={() => void query.refetch()} className="sb-btn-ghost text-xs">
          <RefreshCw className="h-3.5 w-3.5" />
          최신 값 다시 불러오기
        </button>
      </div>
    </div>
  );
}
