import type { components } from "@sallimbook/api-client";
import { BottomSheet } from "../../shared/BottomSheet";
import {
  currentMonthSeoul,
  formatDateKo,
  formatDayKo,
  formatKrw,
  formatKrwSigned,
  formatMonthShortKo,
} from "../../shared/format";
import type { Holding } from "../../shared/overviewQuery";
import { Fact, Facts } from "../../shared/ui";
import { useReveal } from "../auth/useReveal";
import { LinkedCards, LinkedPlans } from "../living/LinkedPayments";
import { accountTail, loadAccountNumber, useCopyAccountNumber } from "./accountNumber";
import { ACCOUNT_TYPE_KO, ASSET_CATEGORY_KO, INVESTMENT_ACCOUNT_TYPES } from "./assetLabels";
import { formatPercentSigned, formatShare } from "./holdings";

type Account = components["schemas"]["AccountResponse"];
type Asset = components["schemas"]["AssetResponse"];
type Investment = components["schemas"]["InvestmentHolding"];

/** Everything known about one account, asset or loan, and what is paid from it. */
export function HoldingSheet({
  item,
  account,
  asset,
  investment,
  owner,
  onClose,
  onEditAmount,
  onEdit,
}: {
  item: Holding;
  account?: Account;
  asset?: Asset;
  investment?: Investment;
  owner: string;
  onClose: () => void;
  onEditAmount: () => void;
  onEdit: (field?: "number" | "contributed") => void;
}) {
  const current = currentMonthSeoul();
  const kind = account
    ? `${account.institution_name} ${ACCOUNT_TYPE_KO[account.account_type] ?? ""}`.trim()
    : ASSET_CATEGORY_KO[item.category];
  const canEdit = Boolean(account ?? asset);
  const takesContribution =
    account &&
    (INVESTMENT_ACCOUNT_TYPES.has(account.account_type) || Boolean(account.contributed_krw));
  const endedOn = (account?.asset ?? asset)?.ended_on;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={item.name}
      subtitle={[kind, owner].filter(Boolean).join(", ")}
      action={
        canEdit && (
          <button type="button" className="sb-btn-ghost" onClick={() => onEdit()}>
            수정
          </button>
        )
      }
    >
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2 pb-3">
        <div>
          <p className="text-xs text-[var(--text-muted)]">
            {item.basis_month
              ? `${formatMonthShortKo(item.basis_month, current)} 금액`
              : "아직 금액이 없어요"}
          </p>
          {item.owned_amount_krw !== null && (
            <p className="text-2xl font-bold tracking-tight tabular-nums">
              {formatKrw(item.owned_amount_krw)}
            </p>
          )}
        </div>
        <button type="button" className="sb-btn-secondary shrink-0" onClick={onEditAmount}>
          {item.owned_amount_krw === null ? "금액 적기" : "금액 고치기"}
        </button>
      </div>

      <Facts>
        {item.amount_basis === "whole" && item.household_share !== "1" && (
          <Fact label="전체 평가액과 지분">
            {formatKrw(item.input_amount_krw)}, {formatShare(item.household_share)}
          </Fact>
        )}
        {account && <AccountNumber account={account} onAdd={() => onEdit("number")} />}
        {investment ? (
          <>
            <Fact
              label={
                investment.contributed_as_of
                  ? `넣은 원금 (${formatDayKo(investment.contributed_as_of)})`
                  : "넣은 원금"
              }
            >
              {formatKrw(investment.contributed_krw)}
            </Fact>
            <Fact label="수익">
              {formatKrwSigned(investment.gain_krw)}
              {investment.return_percent !== null &&
                ` (${formatPercentSigned(investment.return_percent)})`}
            </Fact>
          </>
        ) : (
          takesContribution && (
            <Fact label="넣은 원금">
              {account.contributed_krw ? (
                formatKrw(account.contributed_krw)
              ) : (
                <button
                  type="button"
                  className="sb-inline-btn"
                  onClick={() => onEdit("contributed")}
                >
                  적으면 수익률이 보여요
                </button>
              )}
            </Fact>
          )
        )}
        {!item.included && <Fact label="우리 집 합계">넣지 않음</Fact>}
        {endedOn && <Fact label="종료">{formatDateKo(endedOn)}</Fact>}
        {account?.purpose && <Fact label="용도">{account.purpose}</Fact>}
        {!account && asset?.note && <Fact label="메모">{asset.note}</Fact>}
      </Facts>

      {account && (
        <>
          <LinkedPlans by="account_id" id={account.id} title="이 계좌로 나가는 돈" />
          <LinkedCards accountId={account.id} />
        </>
      )}
      {item.kind === "liability" && (
        <LinkedPlans by="loan_asset_id" id={item.asset_id} title="이 대출을 갚는 지출" />
      )}
    </BottomSheet>
  );
}

function AccountNumber({ account, onAdd }: { account: Account; onAdd: () => void }) {
  const number = useReveal(() => loadAccountNumber(account.id), account.version);
  const copy = useCopyAccountNumber();
  if (!account.has_number)
    return (
      <Fact label="계좌번호">
        <button type="button" className="sb-inline-btn" onClick={onAdd}>
          번호 추가
        </button>
      </Fact>
    );
  return (
    <Fact label="계좌번호">
      <span className="flex flex-wrap items-center justify-end gap-x-5 gap-y-2">
        <span>{number.value ?? `•••• ${accountTail(account.masked_number) ?? ""}`}</span>
        <button
          type="button"
          className="sb-inline-btn"
          aria-label={number.value ? "계좌번호 숨기기" : "계좌번호 보기"}
          disabled={number.pending}
          onClick={() => (number.value ? number.hide() : void number.show())}
        >
          {number.value ? "숨기기" : "보기"}
        </button>
        <button
          type="button"
          className="sb-inline-btn"
          aria-label="계좌번호 복사"
          onClick={() => void copy(account.id, account.asset.name, number.value)}
        >
          복사
        </button>
      </span>
    </Fact>
  );
}
