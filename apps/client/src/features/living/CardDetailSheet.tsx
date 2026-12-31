import { Link } from "react-router";
import type { components } from "@sallimbook/api-client";
import { BottomSheet } from "../../shared/BottomSheet";
import { formatCardPan, formatKrw } from "../../shared/format";
import { usePaidWith } from "../../shared/PaymentMethods";
import { Fact, Facts } from "../../shared/ui";
import { useReveal } from "../auth/useReveal";
import { cardName, cardTail } from "./cardNumber";
import { LinkedPlans } from "./LinkedPayments";
import { CARD_TYPE_KO } from "./moneyLabels";
import { loadStoredCard, useCopyStoredCard } from "./storedCard";

type Card = components["schemas"]["CardResponse"];

/** Everything known about one card, and what is paid with it. */
export function CardDetailSheet({
  card,
  owner,
  onClose,
  onEdit,
}: {
  card: Card;
  owner: string;
  onClose: () => void;
  onEdit: (changeNumber: boolean) => void;
}) {
  const account = usePaidWith()({ account_id: card.settlement_account_id });
  return (
    <BottomSheet
      open
      onClose={onClose}
      title={cardName(card)}
      subtitle={[
        card.issuer_name,
        card.alias && card.product_name,
        `${CARD_TYPE_KO[card.card_type]}카드`,
        owner,
      ]
        .filter(Boolean)
        .join(", ")}
      action={
        <button type="button" className="sb-btn-ghost" onClick={() => onEdit(false)}>
          수정
        </button>
      }
    >
      <Facts>
        <CardNumberFacts card={card} onAdd={() => onEdit(true)} />
        {card.settlement_day && <Fact label="결제일">매월 {card.settlement_day}일</Fact>}
        {account && (
          <Fact label="결제계좌">
            <Link to={account.to} className="sb-inline-btn">
              {account.name}
            </Link>
          </Fact>
        )}
        {card.annual_fee_krw && <Fact label="연회비">{formatKrw(card.annual_fee_krw)}</Fact>}
        {card.note && <Fact label="메모">{card.note}</Fact>}
      </Facts>
      <LinkedPlans by="card_id" id={card.id} title="이 카드로 나가는 돈" />
    </BottomSheet>
  );
}

/** The last digits, and on request everything a payment page asks for. */
function CardNumberFacts({ card, onAdd }: { card: Card; onAdd: () => void }) {
  const number = useReveal(() => loadStoredCard(card.id), card.version);
  const copy = useCopyStoredCard();
  const shown = number.value;
  if (!card.has_stored_details)
    return (
      <Fact label="카드번호">
        <span className="flex flex-wrap items-center justify-end gap-x-4">
          {cardTail(card) && <span>•••• {cardTail(card)}</span>}
          <button type="button" className="sb-inline-btn" onClick={onAdd}>
            번호 추가
          </button>
        </span>
      </Fact>
    );
  return (
    <>
      <Fact label="카드번호">
        <span className="flex flex-wrap items-center justify-end gap-x-5 gap-y-2">
          <span>{shown ? formatCardPan(shown.pan) : `•••• ${cardTail(card) ?? ""}`}</span>
          <button
            type="button"
            className="sb-inline-btn"
            aria-label={shown ? "카드번호 숨기기" : "카드번호 보기"}
            disabled={number.pending}
            onClick={() => (shown ? number.hide() : void number.show())}
          >
            {shown ? "숨기기" : "보기"}
          </button>
          <button
            type="button"
            className="sb-inline-btn"
            aria-label="카드번호 복사"
            onClick={() => void copy(card, "카드번호", shown)}
          >
            복사
          </button>
        </span>
      </Fact>
      {shown && (
        <Fact label="유효기간">
          {String(shown.expiry_month).padStart(2, "0")}/{String(shown.expiry_year).slice(-2)}
        </Fact>
      )}
      {shown?.cvc && (
        <Fact label="CVC">
          <span className="flex items-center justify-end gap-x-5">
            <span>{shown.cvc}</span>
            <button
              type="button"
              className="sb-inline-btn"
              aria-label="CVC 복사"
              onClick={() => void copy(card, "CVC", shown)}
            >
              복사
            </button>
          </span>
        </Fact>
      )}
    </>
  );
}
