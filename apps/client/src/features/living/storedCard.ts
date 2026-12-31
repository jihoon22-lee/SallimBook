import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { nativeAuth } from "../../platform/nativeAuth";
import { useToast } from "../../shared/ToastProvider";
import { cardName } from "./cardNumber";

type Card = components["schemas"]["CardResponse"];
type StoredCard = components["schemas"]["CardStoredDetailsResponse"];

/** The only call that returns a full card number. The server records who opened it. */
export function loadStoredCard(cardId: string): Promise<StoredCard> {
  return apiCall(() =>
    apiClient.POST("/api/v1/cards/{card_id}/stored-details/reveal", {
      params: { path: { card_id: cardId } },
    }),
  );
}

export function useCopyStoredCard() {
  const { toast } = useToast();
  return async (card: Card, what: "카드번호" | "CVC", shown?: StoredCard | null) => {
    try {
      const stored = shown ?? (await loadStoredCard(card.id));
      const text = what === "CVC" ? stored.cvc : stored.pan;
      const copied =
        text !== null && (await nativeAuth.copySensitiveText(text, `${cardName(card)} ${what}`));
      toast(
        copied
          ? `${cardName(card)} ${what}를 복사했어요.`
          : { message: `${what}를 복사하지 못했어요. 번호를 보고 적어 주세요.`, tone: "error" },
      );
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };
}
