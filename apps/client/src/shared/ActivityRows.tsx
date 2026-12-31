import { activityTitle } from "./activity";
import type { ActivityLike } from "./activity";
import { formatClockKo, formatRelativeKo } from "./format";
import { personLabel } from "./OwnerFilterBar";
import type { HouseholdPerson } from "./OwnerFilterBar";
import { Row, Rows } from "./ui";

interface ActivityEvent extends ActivityLike {
  id: string;
  occurred_at: string;
  actor_member_id?: string | null;
  target_path?: string | null;
}

/** Who changed what and when. A row opens the item while it still exists. */
export function ActivityRows({
  events,
  people,
  clock = false,
}: {
  events: ActivityEvent[];
  people: HouseholdPerson[] | undefined;
  /** Time of day, for rows already listed under their date. */
  clock?: boolean;
}) {
  return (
    <Rows>
      {events.map((event) => (
        <Row
          key={event.id}
          title={activityTitle(event)}
          sub={
            <>
              {event.actor_member_id && (
                <span>{personLabel(people, event.actor_member_id, "individual")}</span>
              )}
              <span>
                {clock ? formatClockKo(event.occurred_at) : formatRelativeKo(event.occurred_at)}
              </span>
            </>
          }
          to={event.target_path ?? undefined}
          chevron={Boolean(event.target_path)}
        />
      ))}
    </Rows>
  );
}
