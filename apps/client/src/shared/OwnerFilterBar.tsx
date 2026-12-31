import { useCallback, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import type { components } from "@sallimbook/api-client";
import { useAuth } from "../features/auth/AuthProvider";
import { apiCall, apiClient } from "../platform/api";
import { allPages } from "./pages";

export type HouseholdPerson = components["schemas"]["PersonResponse"];

export const PEOPLE_QUERY_KEY = ["people"] as const;

const RELATIONS = ["member", "child", "parent", "other"];

/** Everyone in the household, in one order everywhere: me, my spouse, children, parents, others. */
export function useHouseholdPeople(enabled = true) {
  const { member } = useAuth();
  const me = member?.member_id;
  const inOrder = useCallback(
    (people: HouseholdPerson[]) => {
      const place = (person: HouseholdPerson) =>
        person.member_id === me ? -1 : RELATIONS.indexOf(person.relation);
      return [...people].sort((a, b) => place(a) - place(b));
    },
    [me],
  );
  return useQuery({
    queryKey: PEOPLE_QUERY_KEY,
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const res = await allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/household/people", {
            params: { query: { cursor, limit: 100 } },
          }),
        ),
      );
      return res.items;
    },
    select: inOrder,
  });
}

export function relationLabelKo(relation: string): string {
  switch (relation) {
    case "member":
      return "부부";
    case "child":
      return "자녀";
    case "parent":
      return "부모님";
    case "other":
      return "가족";
    default:
      return relation;
  }
}

export function personLabel(
  people: HouseholdPerson[] | undefined,
  personOrMemberId: string | null | undefined,
  ownershipKind?: string | null,
): string {
  if (ownershipKind === "joint" || (!personOrMemberId && ownershipKind !== "individual")) {
    return "공동";
  }
  if (!personOrMemberId) return "공동";
  const found = people?.find((p) => p.id === personOrMemberId || p.member_id === personOrMemberId);
  return found ? found.display_name : "구성원";
}

export type OwnerFilterValue = "all" | "joint" | string;

export function ownerMatches(
  filter: OwnerFilterValue,
  personOrMemberId: string | null | undefined,
  ownershipKind?: string | null,
): boolean {
  if (filter === "all") return true;
  if (filter === "joint") {
    return ownershipKind === "joint" || !personOrMemberId;
  }
  return personOrMemberId === filter;
}

/** Whose records a list shows. One quiet line instead of a row of chips. */
export function OwnerFilter({
  people,
  value,
  onChange,
  includeJoint = true,
  allLabel = "가족 전체",
  aside,
}: {
  people: HouseholdPerson[] | undefined;
  value: OwnerFilterValue;
  onChange: (next: OwnerFilterValue) => void;
  includeJoint?: boolean;
  allLabel?: string;
  /** What the list shows now, such as "17개, 11월 금액 기준", or the month control. */
  aside?: ReactNode;
}) {
  const listed = (people ?? []).filter((p) => p.active || p.id === value);
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3">
      <div className="relative">
        <select
          aria-label="누구 것을 볼지"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`[field-sizing:content] min-h-11 cursor-pointer appearance-none rounded-lg bg-transparent pr-6 font-semibold ${
            value === "all" ? "text-[var(--text)]" : "text-[var(--accent-text)]"
          }`}
        >
          <option value="all">{allLabel}</option>
          {includeJoint && <option value="joint">공동</option>}
          {listed.map((p) => (
            <option key={p.id} value={p.id}>
              {p.display_name}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute top-1/2 right-0 h-4.5 w-4.5 -translate-y-1/2 text-[var(--text-secondary)]"
        />
      </div>
      {aside && <div className="text-xs text-[var(--text-muted)] tabular-nums">{aside}</div>}
    </div>
  );
}

export function OwnerSelect({
  id,
  people,
  value,
  onChange,
  allowJoint = true,
  jointLabel = "부부 공동",
}: {
  id?: string;
  people: HouseholdPerson[] | undefined;
  value: string;
  onChange: (nextId: string) => void;
  allowJoint?: boolean;
  jointLabel?: string;
}) {
  const activePeople = (people ?? []).filter((p) => p.active);
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="sb-input">
      {allowJoint && <option value="">{jointLabel}</option>}
      {activePeople.map((p) => (
        <option key={p.id} value={p.id}>
          {p.display_name} ({relationLabelKo(p.relation)})
        </option>
      ))}
    </select>
  );
}
