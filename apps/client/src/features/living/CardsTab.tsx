import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { errorMessageKo } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { formatDateKo } from "../../shared/format";
import { invalidateFinancial } from "../../shared/invalidations";
import type { LinkTarget } from "../../shared/links";
import {
  ownerMatches,
  personLabel,
  useHouseholdPeople,
  type HouseholdPerson,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";
import { allCardsOptions } from "../../shared/queries";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { CopyTail, Row, Rows, Section, SectionColumns } from "../../shared/ui";
import { CardDetailSheet } from "./CardDetailSheet";
import { cardName, cardTail } from "./cardNumber";
import { EditCardSheet } from "./CardSheets";
import { CARD_TYPE_KO } from "./moneyLabels";
import { useCopyStoredCard } from "./storedCard";

type Card = components["schemas"]["CardResponse"];

/** Cards in use. The last digits copy the whole number, the name opens the card. */
export function CardsTab({
  ownerFilter,
  onShowEveryone,
  target,
  added,
  onAdd,
}: {
  ownerFilter: OwnerFilterValue;
  onShowEveryone: () => void;
  /** Card a link points at: its detail opens. */
  target: LinkTarget | null;
  /** Card just added: its row is highlighted. */
  added: string | null;
  onAdd: () => void;
}) {
  const qc = useQueryClient();
  const { data: people } = useHouseholdPeople();
  const query = useQuery(allCardsOptions);
  const copyNumber = useCopyStoredCard();
  const [detailId, setDetailId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ card: Card; changeNumber: boolean } | null>(null);
  const [ended, setEnded] = useState<{ focus?: string } | null>(null);

  const everything = query.data?.items;
  const handled = useRef<LinkTarget | null>(null);
  useEffect(() => {
    if (!target || !everything || handled.current === target) return;
    handled.current = target;
    const card = everything.find((item) => item.id === target.id);
    if (card?.status !== "active") {
      setEnded({ focus: target.id });
      return;
    }
    if (!ownerMatches(ownerFilter, card.owner_member_id, "individual")) onShowEveryone();
    setDetailId(card.id);
  }, [target, everything, ownerFilter, onShowEveryone]);

  if (!everything) {
    return query.isError ? (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const inUse = everything.filter((card) => card.status === "active");
  const past = everything.filter((card) => card.status !== "active");
  const cards = inUse.filter((card) =>
    ownerMatches(ownerFilter, card.owner_member_id, "individual"),
  );
  const detail = inUse.find((card) => card.id === detailId);
  const refresh = () => void invalidateFinancial(qc, [["cards"]]);

  const row = (card: Card) => {
    const tail = cardTail(card);
    return (
      <Row
        key={card.id}
        title={cardName(card)}
        focused={card.id === added}
        onOpen={() => setDetailId(card.id)}
        sub={[
          card.issuer_name,
          tail &&
            (card.has_stored_details ? (
              <CopyTail
                tail={tail}
                label={`${cardName(card)} 카드번호 복사, 끝자리 ${tail}`}
                onCopy={() => void copyNumber(card, "카드번호")}
              />
            ) : (
              tail
            )),
          personLabel(people, card.owner_member_id, "individual"),
        ]}
        end={
          card.settlement_day && (
            <span className="shrink-0 text-[var(--text-secondary)] tabular-nums">
              {card.settlement_day}일 결제
            </span>
          )
        }
      />
    );
  };

  return (
    <div className="space-y-3.5">
      {cards.length === 0 ? (
        <EmptyState
          title={inUse.length === 0 ? "아직 등록한 카드가 없어요" : "등록된 카드가 없어요"}
          description="카드를 등록하면 결제일을 확인하고 카드번호를 바로 복사할 수 있어요."
          action={
            <button type="button" className="sb-btn-primary" onClick={onAdd}>
              카드 추가
            </button>
          }
        />
      ) : (
        <SectionColumns>
          {Object.entries(CARD_TYPE_KO).map(([type, label]) => {
            const group = cards.filter((card) => card.card_type === type);
            if (group.length === 0) return null;
            return (
              <Section key={type} title={`${label}카드`}>
                <Rows label={`${label}카드`}>{group.map(row)}</Rows>
              </Section>
            );
          })}
        </SectionColumns>
      )}

      {past.length > 0 && (
        <button type="button" className="sb-btn-ghost w-full" onClick={() => setEnded({})}>
          종료한 카드 {past.length}장 보기
        </button>
      )}

      {ended && (
        <EndedCards
          cards={past}
          focus={ended.focus}
          people={people}
          onClose={() => setEnded(null)}
        />
      )}
      {detail && (
        <CardDetailSheet
          key={detail.id}
          card={detail}
          owner={personLabel(people, detail.owner_member_id, "individual")}
          onClose={() => setDetailId(null)}
          onEdit={(changeNumber) => setEditing({ card: detail, changeNumber })}
        />
      )}
      {editing && (
        <EditCardSheet
          card={editing.card}
          changeNumber={editing.changeNumber}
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

function EndedCards({
  cards,
  focus,
  people,
  onClose,
}: {
  cards: Card[];
  focus?: string;
  people: HouseholdPerson[] | undefined;
  onClose: () => void;
}) {
  const sorted = [...cards].sort((a, b) => (b.ended_on ?? "").localeCompare(a.ended_on ?? ""));
  return (
    <BottomSheet open onClose={onClose} title="종료한 카드">
      {focus && !cards.some((card) => card.id === focus) && (
        <p className="py-3 text-[var(--text-secondary)]">삭제했거나 찾을 수 없는 카드예요.</p>
      )}
      <Rows>
        {sorted.map((card) => (
          <Row
            key={card.id}
            focused={card.id === focus}
            title={cardName(card)}
            sub={[
              card.issuer_name,
              cardTail(card),
              personLabel(people, card.owner_member_id, "individual"),
            ]}
            end={
              <span className="shrink-0 text-xs text-[var(--text-muted)] tabular-nums">
                {formatDateKo(card.ended_on)} 종료
              </span>
            }
          />
        ))}
      </Rows>
    </BottomSheet>
  );
}
