import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import {
  currentMonthSeoul,
  formatKrw,
  formatKrwPlain,
  formatKrwSigned,
  formatMonthShortKo,
  parseKrwBigInt,
  shiftMonth,
} from "../../shared/format";
import {
  ownerMatches,
  personLabel,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Amount, Field, Row, Rows, Section } from "../../shared/ui";
import { formatPercentSigned } from "./holdings";

type Item = components["schemas"]["HouseholdComparisonItem"];

/** How much richer or poorer the household got between two months, and because of what. */
export function LiveComparisonSection({ ownerFilter }: { ownerFilter: OwnerFilterValue }) {
  const current = currentMonthSeoul();
  const [from, setFrom] = useState(() => shiftMonth(current, -1));
  const [to, setTo] = useState(current);
  const [showSame, setShowSame] = useState(false);
  const { data: people } = useHouseholdPeople();

  const valid = Boolean(from && to && from < to);
  const query = useQuery({
    queryKey: ["comparison", from, to, ownerFilter],
    enabled: valid,
    placeholderData: keepPreviousData,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/household-comparison", {
          params: {
            query: {
              from,
              to,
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
  const data = valid ? query.data : undefined;

  const items = (data?.items ?? [])
    .filter((item) => ownerMatches(ownerFilter, item.owner_member_id, item.ownership_kind))
    .map(withNetChange);
  // A parent's things are kept out of the household total, yet choosing them asks for exactly those.
  const allSeparate =
    ownerFilter !== "all" && items.length > 0 && items.every((item) => !item.included);
  const size = (item: Item) => {
    const delta = parseKrwBigInt(item.net_assets_delta_krw);
    return delta < 0n ? -delta : delta;
  };
  const counted = allSeparate ? items : items.filter((item) => item.included);
  const changed = counted
    .filter((item) => item.net_assets_delta_krw !== null && size(item) > 0n)
    .sort((a, b) => (size(b) > size(a) ? 1 : size(b) < size(a) ? -1 : 0));
  const unknown = counted.filter((item) => item.net_assets_delta_krw === null);
  const same = counted.filter((item) => item.net_assets_delta_krw !== null && size(item) === 0n);
  const separate = allSeparate ? [] : items.filter((item) => !item.included);
  const own = allSeparate ? separateTotals(items) : null;

  const presets = [
    { label: "한 달 전", month: shiftMonth(to, -1) },
    { label: "지난해 말", month: `${Number(to.slice(0, 4)) - 1}-12` },
    { label: "1년 전", month: shiftMonth(to, -12) },
  ].filter((preset, index, all) => all.findIndex((p) => p.month === preset.month) === index);

  return (
    <div className="space-y-3.5">
      <Section title="비교할 달" className="pb-4">
        <div className="mt-2 grid grid-cols-2 gap-3">
          <Field label="이 달에서" htmlFor="compare-from">
            <input
              id="compare-from"
              type="month"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="sb-input"
            />
          </Field>
          <Field label="이 달까지" htmlFor="compare-to">
            <input
              id="compare-to"
              type="month"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="sb-input"
            />
          </Field>
        </div>
        {to && (
          <div role="group" aria-label="빠른 선택" className="mt-3 flex flex-wrap gap-2">
            {presets.map((preset) => (
              <button
                key={preset.label}
                type="button"
                aria-pressed={from === preset.month}
                className="sb-choice"
                onClick={() => setFrom(preset.month)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        )}
        {!valid && (
          <p role="alert" className="mt-3 text-[var(--danger)]">
            앞 달을 뒤 달보다 이르게 골라 주세요.
          </p>
        )}
      </Section>

      {valid && !data && (query.isError ? null : <ListSkeleton />)}
      {valid && query.isError && (
        <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
      )}
      {data && (
        <div className={`space-y-3.5 ${query.isPlaceholderData ? "opacity-50" : ""}`}>
          <NetChange
            from={formatMonthShortKo(data.from_month, current)}
            to={formatMonthShortKo(data.to_month, current)}
            fromKrw={own ? own.from : data.from_net_assets_krw}
            toKrw={own ? own.to : data.to_net_assets_krw}
            delta={own ? own.delta : data.net_delta_krw}
            percent={own ? null : data.change_percent}
            note={own && "우리 집 합계에는 넣지 않은 항목이에요."}
          />
          {items.length === 0 && <EmptyState title="두 달에 있던 항목이 없어요" />}
          {changed.length > 0 && (
            <Section title="바뀐 항목">
              <Rows label="바뀐 항목">
                {changed.map((item) => (
                  <ChangeRow
                    key={item.asset_id}
                    item={item}
                    owner={personLabel(people, item.owner_member_id, item.ownership_kind)}
                  />
                ))}
              </Rows>
            </Section>
          )}
          {unknown.length > 0 && (
            <Section title="한쪽 금액이 없는 항목">
              <Rows label="한쪽 금액이 없는 항목">
                {unknown.map((item) => (
                  <ChangeRow
                    key={item.asset_id}
                    item={item}
                    owner={personLabel(people, item.owner_member_id, item.ownership_kind)}
                  />
                ))}
              </Rows>
            </Section>
          )}
          {separate.length > 0 && (
            <Section title="합계에서 뺀 항목">
              <Rows label="합계에서 뺀 항목">
                {separate.map((item) => (
                  <ChangeRow
                    key={item.asset_id}
                    item={item}
                    owner={personLabel(people, item.owner_member_id, item.ownership_kind)}
                  />
                ))}
              </Rows>
            </Section>
          )}
          {same.length > 0 &&
            (showSame ? (
              <Section title="그대로인 항목">
                <Rows label="그대로인 항목">
                  {same.map((item) => (
                    <Row
                      key={item.asset_id}
                      title={item.name}
                      sub={personLabel(people, item.owner_member_id, item.ownership_kind)}
                      amount={<Amount krw={item.to_amount_krw} className="font-normal" />}
                    />
                  ))}
                </Rows>
              </Section>
            ) : (
              <button
                type="button"
                className="sb-btn-ghost w-full"
                onClick={() => setShowSame(true)}
              >
                그대로인 항목 {same.length}개 보기
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

/**
 * The server leaves the net change of an item outside the household total empty. Here it is what
 * its own amounts say, and a loan that got smaller is a gain there too.
 */
function withNetChange(item: Item): Item {
  if (item.included || item.delta_krw === null) return item;
  const delta = parseKrwBigInt(item.delta_krw);
  return {
    ...item,
    net_assets_delta_krw: (item.kind === "liability" ? -delta : delta).toString(),
  };
}

/** Totals of items that are all outside the household total, unknown while no amount is known. */
function separateTotals(items: Item[]) {
  const net = (field: "from_amount_krw" | "to_amount_krw") => {
    const known = items.filter((item) => item[field] !== null);
    return known.length === 0
      ? null
      : known.reduce((total, item) => {
          const amount = parseKrwBigInt(item[field]);
          return item.kind === "liability" ? total - amount : total + amount;
        }, 0n);
  };
  const [from, to] = [net("from_amount_krw"), net("to_amount_krw")];
  return {
    from: from === null ? null : from.toString(),
    to: to === null ? null : to.toString(),
    delta: from === null || to === null ? null : (to - from).toString(),
  };
}

function NetChange({
  from,
  to,
  fromKrw,
  toKrw,
  delta,
  percent,
  note,
}: {
  from: string;
  to: string;
  fromKrw: string | null;
  toKrw: string | null;
  delta: string | null;
  percent: string | null;
  note: string | null;
}) {
  return (
    <Section title="순자산 변화" className="pb-4">
      {delta === null ? (
        <p className="mt-1 text-[var(--text-muted)]">
          {fromKrw === null ? from : to}에 적은 금액이 없어서 비교할 수 없어요.
        </p>
      ) : (
        <p className="mt-1 flex flex-wrap items-baseline gap-x-2.5">
          <strong
            className={`text-2xl font-bold tracking-tight tabular-nums ${
              parseKrwBigInt(delta) < 0n ? "text-[var(--danger)]" : ""
            }`}
          >
            {formatKrwSigned(delta)}
          </strong>
          {percent && (
            <span className="font-medium text-[var(--text-secondary)] tabular-nums">
              {formatPercentSigned(percent)}
            </span>
          )}
        </p>
      )}
      <dl className="mt-3 space-y-1.5">
        {[
          { label: from, krw: fromKrw },
          { label: to, krw: toKrw },
        ].map((line) => (
          <div key={line.label} className="flex justify-between gap-3">
            <dt className="text-[var(--text-secondary)]">{line.label} 순자산</dt>
            <dd className="tabular-nums">
              {line.krw === null ? "기록 없음" : formatKrw(line.krw)}
            </dd>
          </div>
        ))}
      </dl>
      {note && <p className="mt-2 text-xs text-[var(--text-muted)]">{note}</p>}
    </Section>
  );
}

function ChangeRow({ item, owner }: { item: Item; owner: string }) {
  const side = (krw: string | null, held: boolean) =>
    krw === null ? (held ? "금액 없음" : "없음") : formatKrwPlain(krw);
  const delta = item.net_assets_delta_krw;
  return (
    <Row
      title={item.name}
      sub={
        <>
          <span className="tabular-nums">
            {side(item.from_amount_krw, item.status !== "added")}
            <span aria-hidden> → </span>
            <span className="sr-only">에서 </span>
            {side(item.to_amount_krw, item.status !== "removed")}
          </span>
          <span>{owner}</span>
        </>
      }
      amount={
        delta === null ? (
          <span className="text-xs text-[var(--text-muted)]">비교 못 함</span>
        ) : (
          <Amount
            krw={delta}
            signed
            className={parseKrwBigInt(delta) < 0n ? "text-[var(--danger)]" : ""}
          />
        )
      }
    />
  );
}
