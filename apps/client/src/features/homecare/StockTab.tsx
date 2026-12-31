import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Minus, Plus } from "lucide-react";
import type { LinkTarget } from "../../shared/links";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Row, Rows, Section, Status } from "../../shared/ui";
import { homecareErrorKo, useStockChange } from "./actions";
import { byName, counted, stockNote, usedIn, type Adding, type Consumable } from "./homecare";
import { ConsumableSheet } from "./ConsumableSheets";
import { EndedSheet } from "./EndedSheet";
import { consumablesOptions, replacementsOptions } from "./queries";

/** How many of each consumable are left, whichever appliance uses it. */
export function StockTab({
  target,
  onFollowed,
  added,
  onAdded,
  onAdd,
}: {
  target: LinkTarget | null;
  onFollowed: () => void;
  /** Consumable just added or taken back into use: its row is highlighted. */
  added: string | null;
  onAdded: (consumableId: string) => void;
  onAdd: (next: Adding) => void;
}) {
  const query = useQuery(consumablesOptions);
  const links = useQuery(replacementsOptions);
  const [openId, setOpenId] = useState<string | null>(null);
  const [ended, setEnded] = useState<{ focus: string | null } | null>(null);

  const everything = query.data?.items;
  useEffect(() => {
    if (!target || !everything) return;
    onFollowed();
    if (everything.some((item) => item.id === target.id && item.status === "active"))
      setOpenId(target.id);
    else setEnded({ focus: target.id });
  }, [target, everything, onFollowed]);

  if (!everything) {
    return query.isError ? (
      <ErrorBanner message={homecareErrorKo(query.error)} onRetry={() => void query.refetch()} />
    ) : (
      <ListSkeleton />
    );
  }

  const items = byName(everything.filter((item) => item.status === "active"));
  const past = everything.filter((item) => item.status === "ended");
  const open = items.find((item) => item.id === openId);
  const usedBy = (id: string) =>
    usedIn(
      (links.data?.items ?? [])
        .filter((link) => link.consumable_id === id)
        .map((link) => link.appliance_name),
    );

  return (
    <div className="space-y-3.5">
      {items.length === 0 ? (
        <EmptyState
          title="아직 등록한 소모품이 없어요"
          description="정수기 필터, 먼지봉투, 세제처럼 떨어지면 곤란한 것을 적어 두면 남은 수량을 함께 볼 수 있어요."
          action={
            <button
              type="button"
              className="sb-btn-primary"
              onClick={() => onAdd({ kind: "consumable" })}
            >
              소모품 추가
            </button>
          }
        />
      ) : (
        <Section title="남은 수량">
          <Rows label="남은 수량">
            {items.map((item) => (
              <StockRow
                key={item.id}
                item={item}
                usedBy={usedBy(item.id)}
                focused={item.id === added}
                onOpen={() => setOpenId(item.id)}
              />
            ))}
          </Rows>
        </Section>
      )}

      {past.length > 0 && (
        <button
          type="button"
          className="sb-btn-ghost w-full"
          onClick={() => setEnded({ focus: null })}
        >
          보관한 소모품 {past.length}개 보기
        </button>
      )}

      {open && (
        <ConsumableSheet
          key={open.id}
          item={open}
          onClose={() => setOpenId(null)}
          onLink={() => {
            setOpenId(null);
            onAdd({ kind: "link", consumableId: open.id });
          }}
          onOrder={() => {
            setOpenId(null);
            onAdd({ kind: "order", consumableId: open.id });
          }}
        />
      )}
      {ended && (
        <EndedSheet
          kind="consumable"
          title="보관한 소모품"
          items={past}
          focus={ended.focus}
          onClose={() => setEnded(null)}
          onRestored={(id) => {
            setEnded(null);
            onAdded(id);
          }}
        />
      )}
    </div>
  );
}

function StockRow({
  item,
  usedBy,
  focused,
  onOpen,
}: {
  item: Consumable;
  usedBy: string | undefined;
  focused: boolean;
  onOpen: () => void;
}) {
  const change = useStockChange();
  const note = stockNote(item);
  return (
    <Row
      title={item.name}
      openLabel={item.name}
      sub={[note && <Status tone="warning">{note}</Status>, usedBy]}
      focused={focused}
      onOpen={onOpen}
      end={
        <div className="sb-above -mr-2.5 flex shrink-0 items-center">
          <button
            type="button"
            className="sb-icon-btn"
            aria-label={`${item.name} 하나 빼기`}
            disabled={change.disabled || item.stock_quantity === 0}
            onClick={() =>
              change.mutate({ item, change: { delta: -1, kind: "adjustment", reason: "사용" } })
            }
          >
            <Minus className="h-5 w-5" />
          </button>
          <span className="sb-amount min-w-10 text-center">
            {counted(item.stock_quantity, item.unit)}
          </span>
          <button
            type="button"
            className="sb-icon-btn"
            aria-label={`${item.name} 하나 더하기`}
            disabled={change.disabled}
            onClick={() =>
              change.mutate({ item, change: { delta: 1, kind: "receipt", reason: "입고" } })
            }
          >
            <Plus className="h-5 w-5" />
          </button>
        </div>
      }
    />
  );
}
