import { useLayoutEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useMonth } from "./MonthContext";

/** The item a link points at. A new object for every visit, so the same link works twice. */
export interface LinkTarget {
  id: string;
}

/**
 * Links name the item (`focus`) and the month (`month`) they are about. Both are read once and
 * then leave the address, so Back or a tab change never reopens something already closed.
 */
export function useLinkTarget(): LinkTarget | null {
  const [params, setParams] = useSearchParams();
  const { setMonth } = useMonth();
  const focus = params.get("focus");
  const month = params.get("month");
  const tab = params.get("tab");
  const [target, setTarget] = useState<(LinkTarget & { tab: string | null }) | null>(null);
  // Each tab opens its item when it is first shown, so a tab opened later must start without one.
  if (target && target.tab !== tab) setTarget(null);

  useLayoutEffect(() => {
    if (!focus && !month) return;
    if (month) setMonth(month);
    if (focus) setTarget({ id: focus, tab });
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("focus");
        next.delete("month");
        return next;
      },
      { replace: true },
    );
  }, [focus, month, tab, setMonth, setParams]);

  return target;
}

/**
 * Where an address from an earlier version leads now. The id moves into `focus`, a month into
 * `month`, and any other query stays.
 */
export function legacyTarget(
  to: string,
  params: Readonly<Record<string, string | undefined>>,
  search: string,
): string {
  const [path = "/", base = ""] = to.split("?");
  const next = new URLSearchParams(base);
  new URLSearchParams(search).forEach((value, key) => {
    if (!next.has(key)) next.set(key, value);
  });
  if (params.id) next.set("focus", params.id);
  if (params.month) next.set("month", params.month);
  const query = next.toString();
  return query ? `${path}?${query}` : path;
}
