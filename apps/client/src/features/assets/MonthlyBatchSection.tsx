import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  apiCall,
  apiClient,
  errorMessageKo,
  newIdempotencyKey,
  toApiError,
} from "../../platform/api";
import {
  currentMonthSeoul,
  formatDayKo,
  formatKrw,
  formatKrwPlain,
  formatMonthShortKo,
  sanitizeKrwInput,
  shiftMonth,
} from "../../shared/format";
import { endedDuringMonth, heldInMonth, ownedKrw } from "../../shared/household";
import { invalidateFinancial } from "../../shared/invalidations";
import { useKeepMonth, useMonth } from "../../shared/MonthContext";
import { overviewOptions } from "../../shared/overviewQuery";
import {
  ownerMatches,
  personLabel,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { allAssetsOptions, assetMonthOptions } from "../../shared/queries";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { MoneyInput, Section, SectionColumns } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { byGroup, formatShare, holdingGroup, type HoldingGroup } from "./holdings";

type BatchItem = components["schemas"]["MonthBatchValueItem"];

interface AmountRow {
  assetId: string;
  name: string;
  owner: string;
  liability: boolean;
  included: boolean;
  /** Day it ended in this month: its last amount is still asked for, but it is no longer ours. */
  ended: string | null;
  basis: "whole" | "owned";
  share: string;
  group: HoldingGroup;
  /** Entered for this month. */
  saved: string | null;
  /** The latest amount entered before this month. */
  last: { krw: string; month: string } | null;
}

/** One month's amounts for everything held, starting from what was written last. */
export function MonthlyBatchSection({
  month,
  ownerFilter,
}: {
  month: string;
  ownerFilter: OwnerFilterValue;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { resetMonth } = useMonth();
  const { data: people } = useHouseholdPeople();
  const current = currentMonthSeoul();
  const monthName = formatMonthShortKo(month, current);

  const [draft, setDraft] = useState<Record<string, string>>({});
  const [kept, setKept] = useState<Record<string, boolean>>({});
  // The revision the edits started from. Undefined while nothing is being edited.
  const [editBase, setEditBase] = useState<
    { revision_id: string; version: number } | null | undefined
  >(undefined);

  const monthQuery = useQuery(assetMonthOptions(month));
  const assetsQuery = useQuery(allAssetsOptions);
  const before = useQuery(overviewOptions(shiftMonth(month, -1)));
  const now = useQuery(overviewOptions(month));

  const record = monthQuery.data;
  const values = useMemo(
    () => new Map((record?.values ?? []).map((value) => [value.asset_id, value])),
    [record],
  );
  const rows = useMemo(() => {
    const previous = new Map((before.data?.holdings.items ?? []).map((i) => [i.asset_id, i]));
    const present = new Map((now.data?.holdings.items ?? []).map((i) => [i.asset_id, i]));
    return (assetsQuery.data?.items ?? [])
      .filter((asset) => heldInMonth(asset, month))
      .map((asset): AmountRow => {
        const value = values.get(asset.id);
        const last = previous.get(asset.id);
        return {
          assetId: asset.id,
          name: asset.name,
          owner: personLabel(people, asset.owner_member_id, asset.ownership_kind),
          liability: asset.kind === "liability",
          included: asset.inclusion_status === "included",
          ended: endedDuringMonth(asset, month) ? (asset.ended_on ?? null) : null,
          basis: asset.amount_basis,
          share: asset.household_share,
          group: holdingGroup(present.get(asset.id) ?? last ?? asset),
          saved:
            value?.verification_state === "verified" && value.amount_basis === asset.amount_basis
              ? value.input_amount_krw
              : null,
          // An amount entered on another basis cannot stand in for this one.
          last:
            last?.input_amount_krw && last.basis_month && last.amount_basis === asset.amount_basis
              ? { krw: last.input_amount_krw, month: last.basis_month }
              : null,
        };
      });
  }, [assetsQuery.data, before.data, now.data, month, people, values]);

  const isConfirmed = record?.state === "confirmed";
  const changes = Object.keys(draft).length;
  useKeepMonth(changes > 0);
  const stale =
    editBase !== undefined &&
    (editBase?.revision_id !== record?.revision_id || editBase?.version !== record?.version);
  const base = editBase === undefined ? record : editBase;

  const discard = () => {
    setEditBase(undefined);
    setDraft({});
    setKept({});
  };
  const edit = (next: Record<string, string>, keeps: boolean) => {
    setEditBase((prev) => (prev === undefined ? (record ?? null) : prev));
    setDraft((prev) => ({ ...prev, ...next }));
    setKept((prev) => ({
      ...prev,
      ...Object.fromEntries(Object.keys(next).map((id) => [id, keeps])),
    }));
  };
  const dropDraft = (assetId: string) => {
    const { [assetId]: _dropped, ...rest } = draft;
    setDraft(rest);
    if (Object.keys(rest).length === 0) discard();
  };

  const batchMutation = useWriteMutation({
    mutationFn: async (confirmAfter: boolean) => {
      const items = Object.entries(draft).map(([assetId, raw]): BatchItem => {
        const amount = sanitizeKrwInput(raw);
        const value = values.get(assetId);
        return kept[assetId] &&
          value?.verification_state === "carried_unconfirmed" &&
          value.input_amount_krw === amount
          ? { asset_id: assetId, verify_carried: true }
          : // A cleared field must stay empty even if the server could carry the last amount.
            { asset_id: assetId, input_amount_krw: amount || null, verify_carried: false };
      });
      if (items.length > 0) {
        return apiCall(() =>
          apiClient.PUT("/api/v1/asset-months/{month}/batch-values", {
            params: {
              path: { month },
              header: {
                ...(base ? { "If-Match": `"${base.version}"` } : {}),
                "Idempotency-Key": newIdempotencyKey(),
              },
            },
            body: { revision_id: base?.revision_id, items, confirm: confirmAfter },
          }),
        );
      }
      let revision =
        base ??
        (await apiCall(() =>
          apiClient.POST("/api/v1/asset-months/{month}/draft", {
            params: { path: { month }, header: { "Idempotency-Key": newIdempotencyKey() } },
            body: { copy_previous: false },
          }),
        ));
      // An account renamed or added since is taken over first, as saving an amount does.
      if (record?.scope_stale)
        revision = await apiCall(() =>
          apiClient.POST("/api/v1/asset-months/{month}/sync-scope", {
            params: { path: { month }, header: { "If-Match": `"${revision.version}"` } },
            body: { revision_id: revision.revision_id },
          }),
        );
      await apiCall(() =>
        apiClient.POST("/api/v1/asset-months/{month}/confirm", {
          params: {
            path: { month },
            header: {
              "If-Match": `"${revision.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            revision_id: revision.revision_id,
            acknowledge_non_month_end_dates: true,
            acknowledge_scope_change: true,
          },
        }),
      );
      return { state: "confirmed" as const, totals: null };
    },
    onSuccess: async (saved, confirmAfter) => {
      // Show the saved revision before editing resumes. The one loaded earlier would look like
      // a change by the other person.
      const queryKey = assetMonthOptions(month).queryKey;
      if ("values" in saved && !saved.next_cursor) qc.setQueryData(queryKey, saved);
      void invalidateFinancial(qc);
      await qc.invalidateQueries({ queryKey });
      discard();
      const open = (saved.totals?.missing_count ?? 0) + (saved.totals?.carried_count ?? 0);
      toast(
        !confirmAfter
          ? isConfirmed
            ? `마감을 열고 ${monthName} 금액을 저장했어요.`
            : `${monthName} 금액을 저장했어요.`
          : saved.state === "confirmed"
            ? `${monthName}을 마감했어요.`
            : `금액을 저장했어요. 아직 적지 않은 ${open}개를 채우면 마감할 수 있어요.`,
      );
    },
    onError: (err) => {
      // The other person wrote this month's first amounts meanwhile: show them beside these.
      if (toApiError(err).code === "VERSION_REQUIRED") void monthQuery.refetch();
      toast({ message: errorMessageKo(err), tone: "error" });
    },
  });

  const reopenMutation = useWriteMutation({
    mutationFn: async () => {
      if (!record) return;
      await apiCall(() =>
        apiClient.POST("/api/v1/asset-months/{month}/reopen", {
          params: {
            path: { month },
            header: {
              "If-Match": `"${record.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: { revision_id: record.revision_id, reason: "월말 금액 수정" },
        }),
      );
    },
    onSuccess: () => {
      void invalidateFinancial(qc, [["asset-month", month]]);
      toast(`${monthName} 마감을 열었어요.`);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (month > current)
    return (
      <EmptyState
        title={`${monthName}은 아직 시작하지 않았어요`}
        action={
          <button type="button" className="sb-btn-secondary" onClick={resetMonth}>
            이번 달 보기
          </button>
        }
      />
    );
  const failed = [monthQuery, assetsQuery, before].find((query) => query.isError && !query.data);
  if (failed)
    return (
      <ErrorBanner
        message={errorMessageKo(failed.error)}
        onRetry={() => {
          void monthQuery.refetch();
          void assetsQuery.refetch();
          void before.refetch();
        }}
      />
    );
  if (monthQuery.isPending || !assetsQuery.data || before.isPending) return <ListSkeleton />;

  const assets = assetsQuery.data.items;
  const shown = rows.filter((row) => {
    const asset = assets.find((item) => item.id === row.assetId);
    return asset && ownerMatches(ownerFilter, asset.owner_member_id, asset.ownership_kind);
  });
  if (shown.length === 0)
    return (
      <EmptyState
        title={`${monthName}에 적을 항목이 없어요`}
        description="보유 목록에서 계좌나 자산을 추가하면 여기에서 금액을 적을 수 있어요."
      />
    );

  const held = shown.filter((row) => !row.ended);
  const ended = shown.filter((row) => row.ended);
  let net = 0n;
  let fromLast = 0;
  let unknown = 0;
  for (const row of held) {
    if (!row.included) continue;
    const typed = draft[row.assetId];
    const amount = typed ?? row.saved ?? row.last?.krw ?? "";
    if (amount === "") {
      unknown++;
      continue;
    }
    if (typed === undefined && row.saved === null) fromLast++;
    const owned = ownedKrw(amount, row.basis, row.share);
    net += row.liability ? -owned : owned;
  }
  const keepable = held.filter(
    (row) => row.last && row.saved === null && draft[row.assetId] === undefined,
  );
  const busy = batchMutation.isPending || reopenMutation.isPending;
  const status = isConfirmed
    ? "마감한 달이에요. 고쳐서 저장하면 마감이 열려요."
    : [
        fromLast > 0 && `${fromLast}개는 지난번에 적은 금액으로 계산했어요.`,
        unknown > 0 && `금액이 없는 ${unknown}개는 빼고 계산했어요.`,
      ]
        .filter(Boolean)
        .join(" ") || "모두 적었어요.";

  return (
    <div className="space-y-3.5" data-amount-sheet>
      <Section title="예상 순자산" className="pb-4">
        <p className="mt-1 text-2xl font-bold tracking-tight tabular-nums">{formatKrw(net)}</p>
        <p className="mt-1 text-xs text-[var(--text-muted)]" role="status">
          {status}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {keepable.length > 0 && (
            <button
              type="button"
              className="sb-btn-secondary"
              disabled={busy || stale}
              onClick={() =>
                edit(Object.fromEntries(keepable.map((row) => [row.assetId, row.last!.krw])), true)
              }
            >
              모두 전월 유지
            </button>
          )}
          {isConfirmed ? (
            <button
              type="button"
              className="sb-btn-ghost"
              disabled={reopenMutation.disabled || busy || stale || changes > 0}
              onClick={() => reopenMutation.mutate()}
            >
              마감 열기
            </button>
          ) : (
            <button
              type="button"
              className="sb-btn-ghost"
              disabled={stale || batchMutation.disabled}
              onClick={() => batchMutation.mutate(true)}
            >
              이 달 마감
            </button>
          )}
        </div>
      </Section>

      {stale && (
        <section className="sb-section pb-4" role="alert">
          <h2 className="sb-section-title">그사이 {monthName} 금액이 바뀌었어요</h2>
          <ul className="sb-rows mt-1">
            {Object.entries(draft).map(([assetId, typed]) => {
              const name = rows.find((row) => row.assetId === assetId)?.name ?? "";
              return (
                <li key={assetId} className="sb-row">
                  <div className="min-w-0 flex-1">
                    <p className="sb-row-title">{name}</p>
                    <p className="sb-row-sub">
                      <span>최신 {formatKrw(values.get(assetId)?.input_amount_krw)}</span>
                      <span>내 입력 {formatKrw(typed)}</span>
                    </p>
                  </div>
                  <button
                    type="button"
                    className="sb-btn-ghost"
                    aria-label={`${name} 최신값 사용`}
                    onClick={() => dropDraft(assetId)}
                  >
                    최신값 사용
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="sb-btn-secondary" onClick={discard}>
              모두 최신값 사용
            </button>
            <button
              type="button"
              className="sb-btn-secondary"
              onClick={() => setEditBase(record ?? null)}
            >
              내 입력 유지 후 검토
            </button>
          </div>
        </section>
      )}

      <SectionColumns>
        {[
          ...byGroup(
            held.filter((row) => row.included),
            (row) => row.group,
          ),
          { id: "separate", label: "합계에서 뺀 항목", rows: held.filter((r) => !r.included) },
          { id: "ended", label: "이 달에 종료한 항목", rows: ended },
        ]
          .filter((group) => group.rows.length > 0)
          .map((group) => (
            <Section key={group.id} title={group.label}>
              <ul className="sb-rows" aria-label={group.label}>
                {group.rows.map((row) => (
                  <AmountLine
                    key={row.assetId}
                    row={row}
                    current={current}
                    typed={draft[row.assetId]}
                    kept={kept[row.assetId] ?? false}
                    disabled={busy}
                    onChange={(raw) =>
                      // Clearing a field that had no entry yet leaves nothing to save.
                      raw === "" && row.saved === null
                        ? dropDraft(row.assetId)
                        : edit({ [row.assetId]: raw }, false)
                    }
                    onKeep={(krw) => edit({ [row.assetId]: krw }, true)}
                  />
                ))}
              </ul>
            </Section>
          ))}
      </SectionColumns>

      {changes > 0 && (
        <div className="sb-savebar">
          <button type="button" className="sb-btn-ghost" disabled={busy} onClick={discard}>
            되돌리기
          </button>
          <button
            type="button"
            className="sb-btn-primary sb-btn-lg flex-1"
            disabled={stale || batchMutation.disabled || reopenMutation.isPending}
            onClick={() => batchMutation.mutate(false)}
          >
            {batchMutation.isPending
              ? "저장 중..."
              : isConfirmed
                ? `마감 열고 ${changes}건 저장`
                : `${changes}건 저장`}
          </button>
        </div>
      )}
    </div>
  );
}

function AmountLine({
  row,
  current,
  typed,
  kept,
  disabled,
  onChange,
  onKeep,
}: {
  row: AmountRow;
  current: string;
  typed: string | undefined;
  kept: boolean;
  disabled: boolean;
  onChange: (raw: string) => void;
  onKeep: (krw: string) => void;
}) {
  const { last } = row;
  return (
    // Sizes follow the text size of the phone: without room for both, the box moves below the name.
    <li className="sb-row flex-wrap">
      <div className="min-w-0 shrink grow-999 basis-26">
        <p className="sb-row-title">{row.name}</p>
        <div className="sb-row-sub">
          {last ? (
            <>
              <span className="whitespace-nowrap tabular-nums">
                {formatMonthShortKo(last.month, current)} {formatKrwPlain(last.krw)}
              </span>
              {!kept && typed === undefined && row.saved === null && (
                <button
                  type="button"
                  className="sb-inline-btn"
                  disabled={disabled}
                  aria-label={`${row.name} ${formatMonthShortKo(last.month, current)} 금액 유지`}
                  onClick={() => onKeep(last.krw)}
                >
                  유지
                </button>
              )}
            </>
          ) : (
            <span>{row.owner}</span>
          )}
          {row.ended && <span>{formatDayKo(row.ended)}에 종료</span>}
          {row.basis === "whole" && row.share !== "1" && (
            <span>전체 평가액, 우리 지분 {formatShare(row.share)}</span>
          )}
        </div>
      </div>
      <MoneyInput
        className="grow basis-44"
        label={`${row.name} 금액 (원)`}
        value={typed ?? row.saved ?? ""}
        disabled={disabled}
        onChange={onChange}
        onEnter={focusNextAmount}
      />
    </li>
  );
}

function focusNextAmount(input: HTMLInputElement) {
  const inputs = Array.from(
    input.closest("[data-amount-sheet]")?.querySelectorAll<HTMLInputElement>("li input") ?? [],
  );
  const next = inputs[inputs.indexOf(input) + 1];
  if (next) next.focus();
  else input.blur();
}
