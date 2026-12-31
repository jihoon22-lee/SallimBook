import { BottomSheet } from "../../shared/BottomSheet";
import { formatDateKo } from "../../shared/format";
import { Row, Rows } from "../../shared/ui";
import { useArchive } from "./archive";

/** What was put away, with a way back into use. */
export function EndedSheet({
  kind,
  title,
  items,
  focus,
  onClose,
  onRestored,
}: {
  kind: "appliance" | "consumable";
  title: string;
  items: Array<{ id: string; name: string; version: number; ended_on?: string | null }>;
  /** Item a link points at. */
  focus: string | null;
  onClose: () => void;
  onRestored: (id: string) => void;
}) {
  const archive = useArchive(kind, (item) => onRestored(item.id));
  const latest = [...items].sort((a, b) => (b.ended_on ?? "").localeCompare(a.ended_on ?? ""));
  return (
    <BottomSheet open onClose={onClose} title={title}>
      {focus && !items.some((item) => item.id === focus) && (
        <p className="py-3 text-[var(--text-secondary)]">삭제했거나 찾을 수 없는 항목이에요.</p>
      )}
      <Rows label={title}>
        {latest.map((item) => (
          <Row
            key={item.id}
            focused={item.id === focus}
            title={item.name}
            sub={`${formatDateKo(item.ended_on)} 보관`}
            end={
              <button
                type="button"
                className="sb-btn-secondary sb-above"
                disabled={archive.disabled}
                onClick={() => archive.mutate({ item, ended: false })}
              >
                <span className="sr-only">{item.name} </span>다시 쓰기
              </button>
            }
          />
        ))}
      </Rows>
    </BottomSheet>
  );
}
