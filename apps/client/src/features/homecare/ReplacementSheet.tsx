import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { BottomSheet } from "../../shared/BottomSheet";
import {
  daysBetween,
  formatDateKo,
  formatDayKo,
  formatDaysLeftKo,
  todaySeoul,
} from "../../shared/format";
import { ConfirmButton, Fact, Facts, Field, Row, Rows, SheetFooter } from "../../shared/ui";
import { useCancelReplacement, useReplace, type ReplacementEntry } from "./actions";
import { CountInput } from "./fields";
import { cadenceKo, counted, shortBy, stockNote, type Replacement } from "./homecare";
import { EditLinkSheet } from "./LinkSheets";
import { historyOptions, replacementsOptions } from "./queries";

/** The past few times are enough to see how the interval really runs. */
const HISTORY_ROWS = 5;

/** One consumable of one appliance: record a replacement on any day, see and change its schedule. */
export function ReplacementSheet({
  linkId,
  onClose,
  onRestock,
}: {
  linkId: string;
  onClose: () => void;
  /** The stock does not cover it; take some in first. */
  onRestock: (entry: ReplacementEntry) => void;
}) {
  const { data } = useQuery(replacementsOptions);
  const [editing, setEditing] = useState(false);
  const item = data?.items.find((link) => link.id === linkId);
  if (!data) return null;
  if (!item)
    return (
      <BottomSheet open onClose={onClose} title="소모품 교체">
        <p className="py-3 text-[var(--text-secondary)]">
          지금은 챙기지 않는 교체예요. 가전에서 다시 켤 수 있어요.
        </p>
      </BottomSheet>
    );
  return (
    <>
      <ReplacementDetail
        item={item}
        onClose={onClose}
        onEdit={() => setEditing(true)}
        onRestock={onRestock}
      />
      {editing && (
        <EditLinkSheet
          item={item}
          onClose={() => setEditing(false)}
          onSaved={() => setEditing(false)}
          onRemoved={onClose}
        />
      )}
    </>
  );
}

function ReplacementDetail({
  item,
  onClose,
  onEdit,
  onRestock,
}: {
  item: Replacement;
  onClose: () => void;
  onEdit: () => void;
  onRestock: (entry: ReplacementEntry) => void;
}) {
  const today = todaySeoul();
  const [on, setOn] = useState(today);
  const [used, setUsed] = useState(String(item.quantity_per_replacement));
  const replace = useReplace(onClose);
  const quantity = Number(used);
  const note = stockNote(item);
  const daysLeft = item.next_check_on === null ? null : daysBetween(today, item.next_check_on);

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={item.consumable_name}
      subtitle={[item.appliance_name, item.appliance_location].filter(Boolean).join(", ")}
      action={
        <button type="button" className="sb-btn-ghost" onClick={onEdit}>
          수정
        </button>
      }
      footer={
        <SheetFooter
          formId="replace"
          submitLabel="교체했어요"
          pending={replace.isPending}
          disabled={replace.disabled || quantity < 1}
        />
      }
    >
      <p className="text-xs text-[var(--text-muted)]">다음 교체</p>
      <p className="pb-3 text-2xl font-bold tracking-tight tabular-nums">
        {item.next_check_on === null ? "정하지 않음" : formatDayKo(item.next_check_on, today)}
        {daysLeft !== null && (
          <span
            className={`ml-2 text-base font-semibold ${daysLeft < 0 ? "text-[var(--danger)]" : "text-[var(--text-muted)]"}`}
          >
            {formatDaysLeftKo(daysLeft)}
          </span>
        )}
      </p>

      <form
        id="replace"
        className="grid grid-cols-2 gap-3 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          const entry = { item, on, quantity };
          if (shortBy(item, quantity) > 0) onRestock(entry);
          else replace.mutate(entry);
        }}
      >
        <Field label="바꾼 날" htmlFor="rep-on">
          <input
            id="rep-on"
            type="date"
            required
            max={today}
            value={on}
            onChange={(e) => setOn(e.target.value)}
            className="sb-input"
          />
        </Field>
        <Field label="쓴 수량" htmlFor="rep-qty">
          <CountInput id="rep-qty" required value={used} onChange={setUsed} unit={item.unit} />
        </Field>
      </form>

      <Facts>
        <Fact label="교체 주기">{cadenceKo(item)}</Fact>
        <Fact label="마지막 교체">
          {item.last_replaced_on ? formatDateKo(item.last_replaced_on) : "기록 없음"}
        </Fact>
        <Fact label="남은 재고">
          <Link to={`/homecare?tab=stock&focus=${item.consumable_id}`} className="sb-inline-btn">
            {counted(item.stock_quantity, item.unit)}
            {note === "조금 남음" && `, ${note}`}
          </Link>
        </Fact>
        <Fact label="쓰는 가전">
          <Link
            to={`/homecare?tab=appliances&focus=${item.appliance_id}`}
            className="sb-inline-btn"
          >
            {item.appliance_name}
          </Link>
        </Fact>
        {item.note && <Fact label="메모">{item.note}</Fact>}
      </Facts>
      <History item={item} />
    </BottomSheet>
  );
}

function History({ item }: { item: Replacement }) {
  const { data } = useQuery(historyOptions(item.id));
  const cancel = useCancelReplacement();
  const past = (data?.items ?? [])
    .filter((entry) => !entry.cancelled_by_movement_id)
    .slice(0, HISTORY_ROWS);
  if (past.length === 0) return null;
  return (
    <section className="mt-4">
      <h3 className="font-semibold text-[var(--text)]">지난 교체</h3>
      <Rows label="지난 교체">
        {past.map((entry) => (
          <Row
            key={entry.id}
            title={formatDateKo(entry.replaced_on)}
            sub={[counted(entry.quantity, item.unit), entry.note]}
            end={
              <ConfirmButton
                label={
                  <>
                    <span className="sr-only">{formatDateKo(entry.replaced_on)} 교체 </span>기록
                    취소
                  </>
                }
                confirmLabel="정말 취소"
                pending={cancel.isPending && cancel.variables.replacementId === entry.id}
                disabled={cancel.disabled}
                onConfirm={() =>
                  cancel.mutate({ item, replacementId: entry.id, quantity: entry.quantity })
                }
              />
            }
          />
        ))}
      </Rows>
    </section>
  );
}
