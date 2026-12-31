import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatDayKo, formatDaysLeftKo, todaySeoul } from "../../shared/format";
import { useLinkedItem, type LinkTarget } from "../../shared/links";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Row, Rows, Section, SectionColumns, Status } from "../../shared/ui";
import { homecareErrorKo, useReplace, type ReplacementEntry } from "./actions";
import { cadenceKo, counted, dueGroups, shortBy, type Adding, type Replacement } from "./homecare";
import { replacementsOptions } from "./queries";
import { ReplacementSheet } from "./ReplacementSheet";
import { RestockSheet } from "./RestockSheet";

/** What to replace, the most pressing first. Only that gets a button of its own. */
export function DueReplacementsTab({
  target,
  added,
  onAdd,
}: {
  target: LinkTarget | null;
  /** Schedule just added: its row is highlighted. */
  added: string | null;
  onAdd: (next: Adding) => void;
}) {
  const query = useQuery(replacementsOptions);
  const [openId, setOpenId] = useState<string | null>(null);
  const [restock, setRestock] = useState<{ id: string; on: string; quantity: number } | null>(null);
  const today = todaySeoul();

  const items = query.data?.items;
  useLinkedItem(target, [query], {
    find: (id) => items?.find((item) => item.id === id)?.id,
    // The sheet says that this one is turned off, and where to turn it on.
    lookUp: async (id) => id,
    open: setOpenId,
  });

  if (!items) {
    return query.isError ? (
      <ErrorBanner message={homecareErrorKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const askRestock = ({ item, on, quantity }: ReplacementEntry) => {
    setOpenId(null);
    setRestock({ id: item.id, on, quantity });
  };
  const short = restock && items.find((item) => item.id === restock.id);

  return (
    <div className="space-y-3.5">
      {items.length === 0 ? (
        <EmptyState
          title="아직 챙길 교체가 없어요"
          description="가전과 소모품을 이어 두면 바꿀 때를 미리 알려 드려요."
          action={
            <button
              type="button"
              className="sb-btn-primary"
              onClick={() => onAdd({ kind: "link" })}
            >
              교체 주기 추가
            </button>
          }
        />
      ) : (
        <SectionColumns>
          {dueGroups(items, today).map((group) => (
            <Section key={group.label} title={group.label}>
              <Rows label={group.label}>
                {group.rows.map(({ item, daysLeft }) => (
                  <ReplacementRow
                    key={item.id}
                    item={item}
                    daysLeft={daysLeft}
                    today={today}
                    urgent={group.urgent}
                    focused={item.id === added}
                    onOpen={() => setOpenId(item.id)}
                    onRestock={askRestock}
                  />
                ))}
              </Rows>
            </Section>
          ))}
        </SectionColumns>
      )}

      {openId && (
        <ReplacementSheet
          key={openId}
          linkId={openId}
          onClose={() => setOpenId(null)}
          onRestock={askRestock}
        />
      )}
      {restock && short && (
        <RestockSheet
          entry={{ item: short, on: restock.on, quantity: restock.quantity }}
          onClose={() => setRestock(null)}
        />
      )}
    </div>
  );
}

function ReplacementRow({
  item,
  daysLeft,
  today,
  urgent,
  focused,
  onOpen,
  onRestock,
}: {
  item: Replacement;
  daysLeft: number | null;
  today: string;
  urgent: boolean;
  focused: boolean;
  onOpen: () => void;
  onRestock: (entry: ReplacementEntry) => void;
}) {
  const replace = useReplace();
  const missing = shortBy(item);
  const stock =
    item.stock_quantity === 0 ? "재고 없음" : `재고 ${counted(item.stock_quantity, item.unit)}`;
  const record = () => {
    const entry = { item, on: today, quantity: item.quantity_per_replacement };
    if (missing > 0) onRestock(entry);
    else replace.mutate(entry);
  };
  return (
    <Row
      title={item.consumable_name}
      openLabel={`${item.consumable_name}, ${item.appliance_name}`}
      sub={[
        urgent && daysLeft !== null && (
          <Status tone={daysLeft < 0 ? "danger" : "warning"}>{formatDaysLeftKo(daysLeft)}</Status>
        ),
        item.appliance_name,
        urgent ? missing > 0 ? <Status tone="warning">{stock}</Status> : stock : cadenceKo(item),
      ]}
      focused={focused}
      onOpen={onOpen}
      {...(urgent
        ? {
            end: (
              <button
                type="button"
                className="sb-btn-primary sb-above shrink-0"
                aria-label={`${item.consumable_name} 교체했어요`}
                disabled={replace.disabled}
                onClick={record}
              >
                교체했어요
              </button>
            ),
          }
        : daysLeft !== null &&
          item.next_check_on !== null && {
            amount: (
              <span className="font-medium text-[var(--text)] tabular-nums">
                {formatDayKo(item.next_check_on, today)}
              </span>
            ),
            amountSub: formatDaysLeftKo(daysLeft),
          })}
    />
  );
}
