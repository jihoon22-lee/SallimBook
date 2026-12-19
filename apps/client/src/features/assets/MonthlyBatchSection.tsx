import {
  type OwnerFilterValue,
  useHouseholdPeople,
  ownerMatches,
  personLabel,
} from "../../shared/OwnerFilterBar";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import {
  shiftMonth,
  sanitizeKrwInput,
  formatMonthKo,
  formatKrw,
  formatKrwInputDisplay,
} from "../../shared/format";
import { useState, useEffect, useMemo } from "react";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { heldInMonth, ownedKrw } from "../../shared/household";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { type components } from "@sallimbook/api-client";
import { invalidateFinancial } from "../../shared/invalidations";
import { PageSkeleton, ErrorBanner, Badge, EmptyState } from "../../shared/Skeleton";
import { Unlock, Wallet, Check, Lock } from "lucide-react";

export function MonthlyBatchSection({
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

  const [editBase, setEditBase] = useState<
    { revision_id: string; version: number } | null | undefined
  >(undefined);
  // Reset local edits when switching month
  useEffect(() => {
    setEditBase(undefined);
    setDraftValues({});
    setVerifiedCarried({});
  }, [month]);

  const monthQuery = useQuery({
    queryKey: ["asset-month", month],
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
        return await allPages((cursor) =>
          apiCall(() =>
            apiClient.GET("/api/v1/asset-months/{month}", {
              params: { path: { month: prevMonth }, query: { cursor, limit: 200 } },
            }),
          ),
        );
      } catch (error) {
        if ((error as { status?: number }).status === 404) return null;
        throw error;
      }
    },
  });

  const assetsQuery = useQuery({
    queryKey: ["assets", "worksheet"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/assets", {
            params: { query: { cursor, status: "all", limit: 200 } },
          }),
        ),
      ),
  });

  const prevByAssetId = useMemo(() => {
    const map = new Map<string, string>();
    const bases = new Map(assetsQuery.data?.items.map((a) => [a.id, a.amount_basis]));
    for (const v of prevMonthQuery.data?.values ?? []) {
      if (
        v.amount_basis !== bases.get(v.asset_id) ||
        v.verification_state === "carried_unconfirmed"
      )
        continue;
      if (v.input_amount_krw !== null && v.input_amount_krw !== undefined) {
        map.set(v.asset_id, v.input_amount_krw);
      }
    }
    return map;
  }, [prevMonthQuery.data, assetsQuery.data]);

  const rows = useMemo(() => {
    const monthVals = new Map((monthQuery.data?.values ?? []).map((v) => [v.asset_id, v]));
    const activeAssets = assetsQuery.data?.items ?? [];
    const list = activeAssets
      .filter((a) => heldInMonth(a, month))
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
          basis: a.amount_basis,
          share: a.household_share,
          savedAmount: mv?.amount_basis === a.amount_basis ? mv.input_amount_krw : null,
          prevAmount: prevByAssetId.get(a.id) ?? null,
          verificationState: mv?.verification_state ?? "missing",
        };
      });
    return list;
  }, [month, monthQuery.data, assetsQuery.data, ownerFilter, prevByAssetId]);

  const isConfirmed = monthQuery.data?.state === "confirmed";
  const dirtyCount = Object.keys(draftValues).length;
  const savedValues = useMemo(
    () => new Map((monthQuery.data?.values ?? []).map((v) => [v.asset_id, v])),
    [monthQuery.data],
  );

  const beginEditing = () =>
    setEditBase((prev) => (prev === undefined ? (monthQuery.data ?? null) : prev));
  const stale =
    editBase !== undefined &&
    (editBase?.revision_id !== monthQuery.data?.revision_id ||
      editBase?.version !== monthQuery.data?.version);
  const currentBase = editBase === undefined ? monthQuery.data : editBase;
  const batchMutation = useWriteMutation({
    mutationFn: async (confirmAfter: boolean) => {
      const items: components["schemas"]["MonthBatchValueItem"][] = [];
      for (const [assetId, raw] of Object.entries(draftValues)) {
        const clean = sanitizeKrwInput(raw);
        const saved = savedValues.get(assetId);
        if (
          verifiedCarried[assetId] &&
          saved?.verification_state === "carried_unconfirmed" &&
          saved.input_amount_krw === clean
        ) {
          items.push({ asset_id: assetId, verify_carried: true });
        } else {
          // An explicitly cleared field must stay empty even if the server can carry the prior month.
          items.push({ asset_id: assetId, input_amount_krw: clean || null, verify_carried: false });
        }
      }
      if (items.length === 0 && !confirmAfter) throw new Error("변경할 금액을 입력해 주세요.");
      if (items.length === 0 && confirmAfter) {
        let revId = currentBase?.revision_id;
        let revVersion = currentBase?.version;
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
        await apiCall(() =>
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
        return { state: "confirmed" as const, totals: null };
      }
      return apiCall(() =>
        apiClient.PUT("/api/v1/asset-months/{month}/batch-values", {
          params: {
            path: { month },
            header: {
              ...(currentBase ? { "If-Match": `"${currentBase.version}"` } : {}),
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            revision_id: currentBase?.revision_id,
            items,
            confirm: confirmAfter,
          },
        }),
      );
    },
    onSuccess: async (saved, confirmAfter) => {
      // Do not reopen the editor against the pre-save revision. It can be null
      // while the first draft is being created and cause a false spouse conflict.
      const queryKey = ["asset-month", month];
      if ("values" in saved && !saved.next_cursor) {
        qc.setQueryData(queryKey, saved);
      }
      void invalidateFinancial(qc);
      await qc.invalidateQueries({ queryKey });
      setEditBase(undefined);
      setDraftValues({});
      setVerifiedCarried({});
      toast(
        confirmAfter
          ? saved.state === "confirmed"
            ? `${formatMonthKo(month)}을 마감 저장했어요.`
            : `작성본을 저장했어요. 미입력 ${saved.totals?.missing_count ?? 0}건, 미확인 ${saved.totals?.carried_count ?? 0}건을 확인하면 마감할 수 있어요.`
          : isConfirmed
            ? "마감을 다시 열고 정정한 작성본을 저장했어요."
            : "변경사항을 일괄 저장했어요.",
      );
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const reopenMutation = useWriteMutation({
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

  if (monthQuery.isError || assetsQuery.isError)
    return (
      <ErrorBanner
        message={errorMessageKo(monthQuery.error ?? assetsQuery.error)}
        onRetry={() => {
          void monthQuery.refetch();
          void assetsQuery.refetch();
        }}
      />
    );
  let missing = 0,
    unverified = 0;
  // Live preview of net worth
  let previewAssets = 0n;
  let previewLiabilities = 0n;
  for (const r of rows) {
    if (r.inclusionStatus === "excluded") continue;
    const effective = draftValues[r.assetId] ?? r.savedAmount;
    if (effective !== undefined && effective !== null && effective !== "") {
      if (draftValues[r.assetId] === undefined && r.verificationState === "carried_unconfirmed")
        unverified++;
      const amt = ownedKrw(effective, r.basis, r.share ?? "1");
      if (r.kind === "liability") previewLiabilities += amt;
      else previewAssets += amt;
    } else missing++;
  }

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
              disabled={
                reopenMutation.disabled || batchMutation.isPending || stale || dirtyCount > 0
              }
              onClick={() => reopenMutation.mutate()}
              className="sb-btn-secondary !min-h-9 text-xs"
            >
              <Unlock className="h-3.5 w-3.5" />
              마감 열기
            </button>
          )}
        </div>
      </div>

      {prevMonthQuery.isError && (
        <ErrorBanner
          message="전월 기록을 불러오지 못했어요."
          onRetry={() => void prevMonthQuery.refetch()}
        />
      )}
      {(missing > 0 || unverified > 0) && (
        <p className="text-sm text-[var(--warning)]" role="status">
          임시 합계 · 미입력 {missing}건 · 전월값 미확인 {unverified}건
        </p>
      )}
      {stale && (
        <section className="sb-card space-y-2 p-4 text-sm" role="alert">
          <strong>다른 기기에서 이 달의 기록을 변경했어요.</strong>
          {Object.entries(draftValues).map(([id, value]) => {
            const latest = savedValues.get(id);
            const name = latest?.name ?? assetsQuery.data?.items.find((a) => a.id === id)?.name;
            return (
              <div key={id} className="flex flex-wrap items-center justify-between gap-2">
                <p>
                  {name} · 최신 {formatKrw(latest?.input_amount_krw)} / 내 입력 {formatKrw(value)}
                </p>
                <button
                  type="button"
                  className="sb-btn-ghost text-xs"
                  aria-label={name + " 최신값 사용"}
                  onClick={() => {
                    const remaining = { ...draftValues };
                    delete remaining[id];
                    setDraftValues(remaining);
                    setVerifiedCarried((prev) => {
                      const next = { ...prev };
                      delete next[id];
                      return next;
                    });
                    if (!Object.keys(remaining).length) setEditBase(undefined);
                  }}
                >
                  이 항목만 최신값 사용
                </button>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="sb-btn-secondary"
              onClick={() => {
                setEditBase(undefined);
                setDraftValues({});
                setVerifiedCarried({});
              }}
            >
              최신값 사용
            </button>
            <button
              type="button"
              className="sb-btn-secondary"
              onClick={() => setEditBase(monthQuery.data ?? null)}
            >
              내 입력 유지 후 검토
            </button>
          </div>
        </section>
      )}
      {rows.length === 0 ? (
        <EmptyState
          icon={<Wallet className="h-6 w-6" />}
          title="업데이트할 자산·계좌가 없어요"
          description="보유 목록 탭에서 계좌나 자산을 먼저 추가해 주세요."
        />
      ) : (
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {rows.map((row) => {
            const currentVal = draftValues[row.assetId] ?? row.savedAmount ?? "";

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
                    {row.basis === "whole" && (
                      <Badge tone="neutral">전체 평가액 × {row.share}</Badge>
                    )}
                    {row.verificationState === "carried_unconfirmed" &&
                      draftValues[row.assetId] === undefined && (
                        <Badge tone="warning">전월값 미확인</Badge>
                      )}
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
                      disabled={batchMutation.isPending || reopenMutation.isPending}
                      aria-label={`${row.name} 금액 (원)`}
                      value={formatKrwInputDisplay(currentVal ?? "")}
                      onChange={(e) => {
                        const clean = sanitizeKrwInput(e.target.value);
                        beginEditing();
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
                      disabled={batchMutation.isPending || reopenMutation.isPending}
                      onClick={() => {
                        beginEditing();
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
            disabled={
              stale || reopenMutation.isPending || batchMutation.disabled || dirtyCount === 0
            }
            onClick={() => batchMutation.mutate(false)}
            className="sb-btn-primary !min-h-10 text-xs"
          >
            <Check className="h-4 w-4" />
            {batchMutation.isPending
              ? "저장 중..."
              : isConfirmed
                ? "마감 열고 정정 저장"
                : "변경사항 일괄 저장"}
          </button>
          {!isConfirmed && (
            <button
              type="button"
              disabled={stale || batchMutation.disabled}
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
