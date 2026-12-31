import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { addKrw, currentMonthSeoul, formatDayKo, todaySeoul } from "../../shared/format";
import type { LinkTarget } from "../../shared/links";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Amount, Row, Rows, Section, SectionColumns } from "../../shared/ui";
import { PayoutSheet } from "./PayoutSheets";
import { payoutsOptions } from "./queries";

/** Benefits that arrived, by year. Each opens with its case, claim and account. */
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
  const handled = useRef<LinkTarget | null>(null);
  useEffect(() => {
    if (!target || !items || handled.current === target) return;
    handled.current = target;
    const { id } = target;
    const payout = items.find((item) => item.id === id || item.cash.id === id);
    if (payout) {
      setDetailId(payout.id);
      return;
    }
    // Money that went back to the insurer has an income record of its own, and so does a payout
    // written since this list was read.
    apiCall(() =>
      apiClient.GET("/api/v1/income/{record_id}/insurance-source", {
        params: { path: { record_id: id } },
      }),
    )
      .then((source) => setDetailId(source.payout_id))
      .catch(() => undefined);
  }, [target, items]);

  if (!items) {
    return query.isError ? (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const today = todaySeoul();
  const yearOf = (item: (typeof items)[number]) =>
    (item.cash.occurred_on ?? item.cash.period_month).slice(0, 4);
  const sorted = [...items].sort((a, b) =>
    (b.cash.occurred_on ?? "").localeCompare(a.cash.occurred_on ?? ""),
  );
  const years = [...new Set(sorted.map(yearOf))];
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
            const rows = sorted.filter((item) => yearOf(item) === year);
            const title = year === currentMonthSeoul().slice(0, 4) ? "올해" : `${year}년`;
            return (
              <Section
                key={year}
                title={title}
                aside={
                  <Amount
                    krw={addKrw(rows.map((item) => item.cash.amount_krw))}
                    className="text-lg font-bold"
                  />
                }
              >
                <Rows label={`${title} 받은 보험금`}>
                  {rows.map((item) => (
                    <Row
                      key={item.id}
                      title={
                        item.cases?.map((row) => row.title).join(", ") ||
                        item.insurer_note ||
                        "보험금"
                      }
                      sub={[
                        item.cash.occurred_on && formatDayKo(item.cash.occurred_on, today),
                        Boolean(item.cases?.length) && item.insurer_note,
                      ]}
                      amount={<Amount krw={item.cash.amount_krw} />}
                      focused={item.id === added}
                      onOpen={() => setDetailId(item.id)}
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
