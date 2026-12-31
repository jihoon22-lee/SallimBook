import type { components } from "@sallimbook/api-client";

type Card = components["schemas"]["CardResponse"];

export const cardName = (card: Card) => card.alias || card.product_name;

/** Last digits kept for recognition. Lists never hold the full number. */
export function cardTail(card: Card): string | null {
  const tail = (card.last_four ?? card.masked_number)?.replace(/\D/g, "").slice(-4);
  return tail?.length === 4 ? tail : null;
}

/** What is typed from a card. The date is kept as its digits, month first. */
export interface CardNumberDraft {
  pan: string;
  expiry: string;
  cvc: string;
}
export const NO_CARD_NUMBER: CardNumberDraft = { pan: "", expiry: "", cvc: "" };

/** Digits of "12/29", also when typed as "1/29" or "5". */
export function expiryDigits(raw: string): string {
  const short = /^(\d)\/(\d*)$/.exec(raw);
  const digits = short ? `0${short[1]}${short[2]}` : raw.replace(/\D/g, "");
  return (Number(digits[0]) > 1 ? `0${digits}` : digits).slice(0, 4);
}

export const formatExpiry = (digits: string) =>
  digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;

/** Checks the typed number and gives what the server stores. */
export function readCardNumber(draft: CardNumberDraft) {
  if (draft.pan.length < 13 || draft.pan.length > 19)
    throw new Error("카드번호를 확인해 주세요. 숫자 13~19자리예요.");
  const month = Number(draft.expiry.slice(0, 2));
  if (draft.expiry.length !== 4 || month < 1 || month > 12)
    throw new Error("유효기간을 카드에 적힌 대로 월과 연도 순서로 적어 주세요.");
  if (draft.cvc && draft.cvc.length < 3) throw new Error("CVC는 숫자 3~4자리예요.");
  return {
    pan: draft.pan,
    expiry_month: month,
    expiry_year: 2000 + Number(draft.expiry.slice(2)),
    cvc: draft.cvc || null,
  };
}
