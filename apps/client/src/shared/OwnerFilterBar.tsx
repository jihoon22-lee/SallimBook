import { allPages } from "./pages";
import { useQuery } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient } from "../platform/api";
import { formatKrw } from "./format";

export type HouseholdPerson = components["schemas"]["PersonResponse"];

export const PEOPLE_QUERY_KEY = ["people"] as const;

export function useHouseholdPeople(enabled = true) {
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

export function OwnerFilterBar({
  people,
  value,
  onChange,
  currentMemberId,
  subtotalKrw,
  subtotalLabel,
  includeJoint = true,
}: {
  people: HouseholdPerson[] | undefined;
  value: OwnerFilterValue;
  onChange: (next: OwnerFilterValue) => void;
  currentMemberId?: string;
  subtotalKrw?: string | null;
  subtotalLabel?: string;
  includeJoint?: boolean;
}) {
  const activePeople = (people ?? []).filter((p) => p.active);
  const sorted = [...activePeople].sort((a, b) => {
    const aMe = a.member_id === currentMemberId || a.id === currentMemberId ? 0 : 1;
    const bMe = b.member_id === currentMemberId || b.id === currentMemberId ? 0 : 1;
    if (aMe !== bMe) return aMe - bMe;
    const order: Record<string, number> = { member: 1, child: 2, parent: 3, other: 4 };
    return (order[a.relation] ?? 9) - (order[b.relation] ?? 9);
  });

  const chips: Array<{ id: OwnerFilterValue; label: string }> = [{ id: "all", label: "전체" }];
  if (includeJoint) chips.push({ id: "joint", label: "공동" });
  for (const p of sorted) {
    const isMe = p.member_id === currentMemberId || p.id === currentMemberId;
    chips.push({ id: p.id, label: isMe ? `${p.display_name}(나)` : p.display_name });
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div
        role="group"
        aria-label="소유자별 필터"
        className="no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5"
      >
        {chips.map((chip) => {
          const active = value === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(chip.id)}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition-all ${
                active
                  ? "bg-[var(--accent)] text-white shadow-xs"
                  : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>
      {subtotalKrw !== undefined && subtotalKrw !== null && (
        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
          <span>{subtotalLabel ?? "선택 합계"}</span>
          <strong className="text-sm font-bold text-[var(--text)] tabular-nums">
            {formatKrw(subtotalKrw)}
          </strong>
        </div>
      )}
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
