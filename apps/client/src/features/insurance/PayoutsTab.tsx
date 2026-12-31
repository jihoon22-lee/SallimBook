import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { addKrw, currentMonthSeoul, formatDayKo, todaySeoul } from "../../shared/format";
import { useLinkedItem, type LinkTarget } from "../../shared/links";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Amount, Row, Rows, Section, SectionColumns } from "../../shared/ui";
import { PayoutSheet } from "./PayoutSheets";
import { payoutsOptions } from "./queries";

/** Benefits that arrived and what went back, by year. Each opens with its case and account. */
export function PayoutsTab({
  target,
  added,
  onAdd,
}: {
  /** Payout a link points at, named by its own id or by that of its income record. */
  target: LinkTarget | null;
  /** Payout just added: its row is highlighted. */
  added: string | null;
  onAdd: () => void;
}) {
  const query = useQuery(payoutsOptions);
  const [detailId, setDetailId] = useState<string | null>(null);

  const items = query.data?.items;
  useLinkedItem(target, [query], {
    find: (id) => items?.find((item) => item.id === id || item.cash.id === id)?.id,
    // Money that went back to the insurer has an income record of its own.
    lookUp: async (id) => {
      const source = await apiCall(() =>
        apiClient.GET("/api/v1/income/{record_id}/insurance-source", {
          params: { path: { record_id: id } },
        }),
      );
      return source.payout_id;
    },
    open: setDetailId,
  });

  if (!items) {
    return query.isError ? (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const today = todaySeoul();
  const dayOf = (cash: (typeof items)[number]["cash"]) => cash.occurred_on ?? cash.period_month;
  const moves = items
    .flatMap((payout) => [
      {
        id: payout.id,
        payout,
        on: dayOf(payout.cash),
        krw: payout.cash.amount_krw,
        back: false,
      },
      // Money can go back in a later year than it came. Lists kept by earlier versions lack it.
      ...(payout.returns ?? []).map((row) => ({
        id: row.id,
        payout,
        on: row.occurred_on ?? dayOf(payout.cash),
        krw: `-${row.amount_krw}`,
        back: true,
      })),
    ])
    .sort((a, b) => b.on.localeCompare(a.on));
  const years = [...new Set(moves.map((move) => move.on.slice(0, 4)))];
  return (
    <div className="pt-3.5">
      {items.length === 0 ? (
        <EmptyState
          title="아직 받은 보험금이 없어요"
          description="보험금이 들어오면 여기에 적어 주세요. 사건과 청구에 함께 이어지고 수입에도 들어가요."
          action={
            <button type="button" className="sb-btn-primary" onClick={onAdd}>
              받은 보험금 추가
            </button>
          }
        />
      ) : (
        <SectionColumns>
          {years.map((year) => {
            const rows = moves.filter((move) => move.on.startsWith(year));
            const title = year === currentMonthSeoul().slice(0, 4) ? "올해" : `${year}년`;
            return (
              <Section
                key={year}
                title={title}
                aside={
                  <Amount
                    krw={addKrw(rows.map((move) => move.krw))}
                    className="text-lg font-bold"
                  />
                }
              >
                <Rows label={`${title} 받은 보험금`}>
                  {rows.map(({ id, payout, on, krw, back }) => (
                    <Row
                      key={id}
                      title={
                        payout.cases?.map((row) => row.title).join(", ") ||
                        payout.insurer_note ||
                        "보험금"
                      }
                      sub={[
                        formatDayKo(on, today),
                        back
                          ? "보험사에 돌려준 돈"
                          : Boolean(payout.cases?.length) && payout.insurer_note,
                      ]}
                      amount={<Amount krw={krw} />}
                      focused={id === added}
                      onOpen={() => setDetailId(payout.id)}
                    />
                  ))}
                </Rows>
              </Section>
            );
          })}
        </SectionColumns>
      )}
      {detailId && (
        <PayoutSheet
          payoutId={detailId}
          onClose={() => setDetailId(null)}
          onReplaced={setDetailId}
        />
      )}
    </div>
  );
}
