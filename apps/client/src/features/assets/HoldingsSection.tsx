import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { errorMessageKo } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import {
  currentMonthSeoul,
  formatDateKo,
  formatKrw,
  formatMonthShortKo,
  parseKrwBigInt,
} from "../../shared/format";
import { invalidateFinancial } from "../../shared/invalidations";
import type { LinkTarget } from "../../shared/links";
import { overviewOptions, type Holding } from "../../shared/overviewQuery";
import {
  ownerMatches,
  personLabel,
  useHouseholdPeople,
  type HouseholdPerson,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { allAccountsOptions, allAssetsOptions } from "../../shared/queries";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Amount, CopyTail, Row, Rows, Section, SectionColumns } from "../../shared/ui";
import { accountTail, useCopyAccountNumber } from "./accountNumber";
import { EditAccountSheet } from "./AccountSheets";
import { AmountSheet } from "./AmountSheet";
import { EditAssetSheet } from "./AssetSheets";
import { HoldingSheet } from "./HoldingSheet";
import {
  byGroup,
  commonBasisMonth,
  formatPercentSigned,
  holdingGroup,
  holdingTotals,
  returnPercent,
} from "./holdings";

type Account = components["schemas"]["AccountResponse"];
type Asset = components["schemas"]["AssetResponse"];
type Investment = components["schemas"]["InvestmentHolding"];

/** What the household holds now, in groups with a subtotal, whatever month was last written. */
export function HoldingsSection({
  ownerFilter,
  onShowEveryone,
  onAdd,
  target,
  added,
}: {
  ownerFilter: OwnerFilterValue;
  onShowEveryone: () => void;
  onAdd: () => void;
  /** Item a link points at: its detail opens. */
  target: LinkTarget | null;
  /** Item just registered: its row is highlighted. */
  added: string | null;
}) {
  const qc = useQueryClient();
  const month = currentMonthSeoul();
  const { data: people } = useHouseholdPeople();
  const overviewQuery = useQuery(overviewOptions(month));
  const accountsQuery = useQuery(allAccountsOptions);
  const assetsQuery = useQuery(allAssetsOptions);
  const copyNumber = useCopyAccountNumber();

  const [detailId, setDetailId] = useState<string | null>(null);
  const [amountId, setAmountId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    id: string;
    field?: "number" | "contributed";
  } | null>(null);
  const [ended, setEnded] = useState<{ focus?: string } | null>(null);

  const overview = overviewQuery.data;
  const everything = overview?.holdings.items;
  const handled = useRef<LinkTarget | null>(null);
  useEffect(() => {
    if (!target || !everything || handled.current === target) return;
    handled.current = target;
    const item = everything.find((i) => i.asset_id === target.id || i.account_id === target.id);
    if (!item) {
      setEnded({ focus: target.id });
      return;
    }
    if (!ownerMatches(ownerFilter, item.owner_member_id, item.ownership_kind)) onShowEveryone();
    setDetailId(item.asset_id);
  }, [target, everything, ownerFilter, onShowEveryone]);

  if (!overview || !everything) {
    return overviewQuery.isError ? (
      <ErrorBanner
        message={errorMessageKo(overviewQuery.error)}
        onRetry={() => void overviewQuery.refetch()}
      />
    ) : (
      <ListSkeleton />
    );
  }

  const accounts = new Map((accountsQuery.data?.items ?? []).map((a) => [a.asset_id, a]));
  const assets = new Map((assetsQuery.data?.items ?? []).map((a) => [a.id, a]));
  const investments = new Map(overview.investments.items.map((i) => [i.asset_id, i]));
  const items = everything.filter((item) =>
    ownerMatches(ownerFilter, item.owner_member_id, item.ownership_kind),
  );
  // A parent's things are kept out of the household total, yet choosing them asks for exactly those.
  const allSeparate = ownerFilter !== "all" && items.every((item) => !item.included);
  const counted = allSeparate ? items : items.filter((item) => item.included);
  const separate = allSeparate ? [] : items.filter((item) => !item.included);
  const basis = commonBasisMonth(items);
  const held = new Set(everything.map((item) => item.asset_id));
  const past = [...assets.values()].filter((asset) => asset.ended_on && !held.has(asset.id));

  const refresh = () => void invalidateFinancial(qc, [["accounts"], ["assets"], ["asset-month"]]);
  const row = (item: Holding) => (
    <HoldingRow
      key={item.asset_id}
      item={item}
      account={accounts.get(item.asset_id)}
      note={assets.get(item.asset_id)?.note}
      investment={investments.get(item.asset_id)}
      people={people}
      month={month}
      basis={basis}
      focused={item.asset_id === added}
      onOpen={() => setDetailId(item.asset_id)}
      onEditAmount={() => setAmountId(item.asset_id)}
      onCopyNumber={(account) => void copyNumber(account.id, item.name)}
    />
  );

  const detail = everything.find((item) => item.asset_id === detailId);
  const amount = everything.find((item) => item.asset_id === amountId);
  const editingAccount = editing ? accounts.get(editing.id) : undefined;
  const editingAsset = editing && !editingAccount ? assets.get(editing.id) : undefined;

  return (
    <div className="space-y-3.5">
      {items.length === 0 ? (
        <EmptyState
          title={everything.length === 0 ? "아직 등록한 자산이 없어요" : "등록된 항목이 없어요"}
          description="통장, 증권 계좌, 전세 보증금, 대출을 등록하면 종류별로 합계를 보여 줘요."
          action={
            <button type="button" className="sb-btn-primary" onClick={onAdd}>
              계좌나 자산 추가
            </button>
          }
        />
      ) : (
        <SectionColumns>
          {byGroup(counted, holdingGroup).map((group) => (
            <Section
              key={group.id}
              title={group.label}
              aside={
                <GroupTotal
                  items={group.rows}
                  investments={group.id === "investment" ? investments : undefined}
                />
              }
            >
              <Rows label={group.label}>{group.rows.map(row)}</Rows>
              {group.id === "investment" && <ReturnNote items={group.rows} known={investments} />}
            </Section>
          ))}
          {separate.length > 0 && (
            <Section title="합계에서 뺀 항목">
              <Rows label="합계에서 뺀 항목">{separate.map(row)}</Rows>
            </Section>
          )}
          <Totals items={counted} separate={allSeparate} />
        </SectionColumns>
      )}

      {past.length > 0 && (
        <button type="button" className="sb-btn-ghost w-full" onClick={() => setEnded({})}>
          종료한 항목 {past.length}개 보기
        </button>
      )}

      {ended && (
        <EndedSheet
          past={past}
          focus={ended.focus}
          loading={assetsQuery.isPending}
          people={people}
          accountOf={(id) => accounts.get(id)}
          onClose={() => setEnded(null)}
        />
      )}
      {detail && (
        <HoldingSheet
          key={detail.asset_id}
          item={detail}
          account={accounts.get(detail.asset_id)}
          asset={assets.get(detail.asset_id)}
          investment={investments.get(detail.asset_id)}
          owner={personLabel(people, detail.owner_member_id, detail.ownership_kind)}
          onClose={() => setDetailId(null)}
          onEditAmount={() => setAmountId(detail.asset_id)}
          onEdit={(field) => setEditing({ id: detail.asset_id, field })}
        />
      )}
      {amount && (
        <AmountSheet key={amount.asset_id} item={amount} onClose={() => setAmountId(null)} />
      )}
      {editingAccount && (
        <EditAccountSheet
          key={editingAccount.id}
          account={editingAccount}
          focusField={editing?.field}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
          onRemoved={() => {
            setEditing(null);
            setDetailId(null);
            refresh();
          }}
        />
      )}
      {editingAsset && (
        <EditAssetSheet
          key={editingAsset.id}
          asset={editingAsset}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
          onRemoved={() => {
            setEditing(null);
            setDetailId(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function HoldingRow({
  item,
  account,
  note,
  investment,
  people,
  month,
  basis,
  focused,
  onOpen,
  onEditAmount,
  onCopyNumber,
}: {
  item: Holding;
  account?: Account;
  note?: string | null;
  investment?: Investment;
  people: HouseholdPerson[] | undefined;
  month: string;
  basis: string | null;
  focused: boolean;
  onOpen: () => void;
  onEditAmount: () => void;
  onCopyNumber: (account: Account) => void;
}) {
  const tail = account && accountTail(account.masked_number);
  const missing = item.owned_amount_krw === null;
  const details = [
    item.basis_month && item.basis_month !== basis && formatMonthShortKo(item.basis_month, month),
    investment?.return_percent != null && formatPercentSigned(investment.return_percent),
  ].filter(Boolean);
  return (
    <Row
      focused={focused}
      title={item.name}
      onOpen={onOpen}
      sub={
        <>
          {account && <span>{account.institution_name}</span>}
          {tail && (
            <CopyTail
              tail={tail}
              label={`${item.name} 계좌번호 복사, 끝자리 ${tail}`}
              onCopy={() => onCopyNumber(account)}
            />
          )}
          <span>{personLabel(people, item.owner_member_id, item.ownership_kind)}</span>
          {!account && note && <span className="line-clamp-1">{note}</span>}
        </>
      }
      amount={
        <button
          type="button"
          onClick={onEditAmount}
          aria-label={
            missing
              ? `${item.name} 금액 적기`
              : `${item.name} 금액 고치기, ${formatKrw(item.owned_amount_krw)}`
          }
          className={`sb-inline-btn ${missing ? "text-xs" : "text-[var(--text)]"}`}
        >
          {missing ? "금액 적기" : <Amount krw={item.owned_amount_krw} />}
        </button>
      }
      amountSub={details.length > 0 ? details.join(", ") : undefined}
    />
  );
}

/** Subtotal of what is shown, with the return on accounts whose principal is known. */
function GroupTotal({
  items,
  investments,
}: {
  items: Holding[];
  investments?: Map<string, Investment>;
}) {
  // Nothing written down yet is not the same as 0 won.
  if (items.every((item) => item.owned_amount_krw === null)) return null;
  const { assets, liabilities } = holdingTotals(items);
  const known = items.flatMap((item) => investments?.get(item.asset_id) ?? []);
  const sum = (field: "value_krw" | "contributed_krw") =>
    known.reduce((total, item) => total + parseKrwBigInt(item[field]), 0n);
  const percent = returnPercent(sum("value_krw"), sum("contributed_krw"));
  return (
    <span className="flex items-baseline gap-2.5">
      {percent !== null && (
        <span className="text-xs font-medium text-[var(--accent-text)] tabular-nums">
          {formatPercentSigned(percent)}
        </span>
      )}
      <Amount krw={(assets + liabilities).toString()} className="text-lg font-bold" />
    </span>
  );
}

/** Says when the group's return leaves out accounts without a principal. */
function ReturnNote({ items, known }: { items: Holding[]; known: Map<string, Investment> }) {
  const counted = items.filter((item) => known.has(item.asset_id)).length;
  if (counted === 0 || counted === items.length) return null;
  return (
    <p className="border-t border-[var(--border)] py-2.5 text-xs text-[var(--text-muted)]">
      수익률은 넣은 원금을 적은 {counted}개로 계산했어요.
    </p>
  );
}

function Totals({ items, separate }: { items: Holding[]; separate: boolean }) {
  const { assets, liabilities, net } = holdingTotals(items);
  return (
    <Section title="합계" className="pb-3">
      <dl className="mt-1 space-y-2">
        {[
          { label: "자산", krw: assets },
          { label: "부채", krw: liabilities },
        ].map((line) => (
          <div key={line.label} className="flex justify-between gap-3">
            <dt className="text-[var(--text-secondary)]">{line.label}</dt>
            <dd className="tabular-nums">{formatKrw(line.krw)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-3 border-t border-[var(--border)] pt-2 text-lg font-bold">
          <dt>순자산</dt>
          <dd className="tabular-nums">{formatKrw(net)}</dd>
        </div>
      </dl>
      {separate && (
        <p className="mt-2 text-xs text-[var(--text-muted)]">
          우리 집 합계에는 넣지 않은 항목이에요.
        </p>
      )}
    </Section>
  );
}

function EndedSheet({
  past,
  focus,
  loading,
  people,
  accountOf,
  onClose,
}: {
  past: Asset[];
  focus?: string;
  loading: boolean;
  people: HouseholdPerson[] | undefined;
  accountOf: (assetId: string) => Account | undefined;
  onClose: () => void;
}) {
  const isFocus = (asset: Asset) =>
    focus !== undefined && (asset.id === focus || accountOf(asset.id)?.id === focus);
  const sorted = [...past].sort((a, b) => (b.ended_on ?? "").localeCompare(a.ended_on ?? ""));
  return (
    <BottomSheet open onClose={onClose} title="종료한 항목">
      {loading ? (
        <p role="status" className="py-3 text-[var(--text-muted)]">
          불러오고 있어요.
        </p>
      ) : (
        <>
          {focus && !past.some(isFocus) && (
            <p className="py-3 text-[var(--text-secondary)]">삭제했거나 찾을 수 없는 항목이에요.</p>
          )}
          <Rows>
            {sorted.map((asset) => (
              <Row
                key={asset.id}
                focused={isFocus(asset)}
                title={asset.name}
                sub={[
                  accountOf(asset.id)?.institution_name,
                  personLabel(people, asset.owner_member_id, asset.ownership_kind),
                ]
                  .filter(Boolean)
                  .join(", ")}
                end={
                  <span className="text-xs text-[var(--text-muted)] tabular-nums">
                    {formatDateKo(asset.ended_on)} 종료
                  </span>
                }
              />
            ))}
          </Rows>
        </>
      )}
    </BottomSheet>
  );
}
