import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { daysBetween, formatDayKo, formatDaysLeftKo, todaySeoul } from "../../shared/format";
import type { LinkTarget } from "../../shared/links";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { Row, Rows, Section, Status } from "../../shared/ui";
import { homecareErrorKo } from "./actions";
import { ApplianceSheet } from "./ApplianceSheets";
import { EndedSheet } from "./EndedSheet";
import { byName, type Adding, type Appliance } from "./homecare";
import { appliancesOptions, replacementsOptions } from "./queries";

/** From here on the end of a warranty stands out, while there is time to call for a repair. */
const WARRANTY_DAYS = 60;

/** Appliances in the house, each with its warranty, consumables and papers. */
export function AppliancesTab({
  target,
  onFollowed,
  added,
  onAdded,
  onAdd,
}: {
  target: LinkTarget | null;
  onFollowed: () => void;
  /** Appliance just added or taken back into use: its row is highlighted. */
  added: string | null;
  onAdded: (applianceId: string) => void;
  onAdd: (next: Adding) => void;
}) {
  const query = useQuery(appliancesOptions);
  // The detail lists what an appliance uses. Asked for here, it is there when the sheet opens.
  useQuery(replacementsOptions);
  const [openId, setOpenId] = useState<string | null>(null);
  const [ended, setEnded] = useState<{ focus: string | null } | null>(null);
  const today = todaySeoul();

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

  return (
    <div className="space-y-3.5">
      {items.length === 0 ? (
        <EmptyState
          title="아직 등록한 가전이 없어요"
          description="정수기나 세탁기를 등록하면 보증 기간과 영수증, 바꿀 소모품을 한곳에서 볼 수 있어요."
          action={
            <button
              type="button"
              className="sb-btn-primary"
              onClick={() => onAdd({ kind: "appliance" })}
            >
              가전 추가
            </button>
          }
        />
      ) : (
        <Section title="쓰는 가전">
          <Rows label="쓰는 가전">
            {items.map((item) => (
              <Row
                key={item.id}
                title={item.name}
                sub={[
                  item.location,
                  [item.manufacturer, item.model].filter(Boolean).join(" "),
                  warrantyNote(item, today),
                ]}
                focused={item.id === added}
                onOpen={() => setOpenId(item.id)}
                chevron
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
          보관한 가전 {past.length}개 보기
        </button>
      )}

      {open && (
        <ApplianceSheet
          key={open.id}
          item={open}
          onClose={() => setOpenId(null)}
          onLink={() => {
            setOpenId(null);
            onAdd({ kind: "link", applianceId: open.id });
          }}
        />
      )}
      {ended && (
        <EndedSheet
          kind="appliance"
          title="보관한 가전"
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

/** Nothing once it is over: an expired warranty is not something to act on. */
function warrantyNote(
  { warranty_until: until, warranty_status: status }: Appliance,
  today: string,
) {
  if (!until || status !== "active") return null;
  const daysLeft = daysBetween(today, until);
  if (daysLeft > WARRANTY_DAYS) return `보증 ${formatDayKo(until, today)}까지`;
  return <Status tone="warning">{`보증 ${formatDaysLeftKo(daysLeft)}`}</Status>;
}
