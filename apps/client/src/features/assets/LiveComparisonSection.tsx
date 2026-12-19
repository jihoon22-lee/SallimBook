import {
  type OwnerFilterValue,
  useHouseholdPeople,
  ownerMatches,
  personLabel,
} from "../../shared/OwnerFilterBar";
import { useState, useEffect } from "react";
import {
  shiftMonth,
  parseKrwBigInt,
  formatMonthKo,
  formatKrw,
  formatKrwSigned,
} from "../../shared/format";
import { useQuery } from "@tanstack/react-query";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { ArrowRightLeft, RefreshCw } from "lucide-react";
import { ErrorBanner, PageSkeleton, Badge } from "../../shared/Skeleton";

export function LiveComparisonSection({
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

      {validRange &&
        items.some(
          (item) =>
            item.included &&
            item.status === "common" &&
            (item.from_amount_krw === null || item.to_amount_krw === null),
        ) && (
          <p className="text-xs text-[var(--text-muted)]">
            각 달에 금액을 확인한 항목만 합산했어요. 한쪽 금액이 없는 보유 항목의 증감은 —로
            표시해요.
          </p>
        )}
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
                    {item.net_assets_delta_krw === null
                      ? "—"
                      : formatKrwSigned(item.net_assets_delta_krw)}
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
