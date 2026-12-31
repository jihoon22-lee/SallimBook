import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { UseQueryResult } from "@tanstack/react-query";
import { useAuth } from "../features/auth/AuthProvider";
import { ApiError, errorMessageKo, toApiError } from "../platform/api";
import { useOnlineStatus } from "../platform/offlineCache";
import { useMonth } from "./MonthContext";
import { useToast } from "./ToastProvider";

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

type LinkedList = Pick<UseQueryResult, "data" | "error" | "isFetching" | "refetch">;

/**
 * Opens the item a link points at, once per visit. A list on the screen can be older than the
 * link: what the partner has just added is not in it yet. So the lists are read once more before
 * anyone is told that the item is gone.
 */
export function useLinkedItem<Item>(
  target: LinkTarget | null,
  /** The first one is what the screen shows. While it is missing, the screen says so itself. */
  lists: readonly [LinkedList, ...LinkedList[]],
  {
    find,
    lookUp,
    open,
  }: {
    find: (id: string) => Item | undefined;
    /** Asks for an item that belongs here although none of the lists names it. */
    lookUp?: (id: string) => Promise<Item | undefined>;
    open: (item: Item) => void;
  },
): void {
  const { toast } = useToast();
  const { appLock } = useAuth();
  const online = useOnlineStatus();
  const visit = useRef<{ target: LinkTarget; step: "look" | "reread" | "done" } | null>(null);

  useEffect(() => {
    // Nothing can be read behind the app lock. The visit goes on once it is open.
    if (!target || lists[0].data === undefined || appLock?.locked) return;
    if (visit.current?.target !== target) visit.current = { target, step: "look" };
    const now = visit.current;
    if (now.step === "done") return;

    const item = find(target.id);
    if (item !== undefined) {
      now.step = "done";
      open(item);
      return;
    }
    if (lists.some((list) => list.isFetching)) return;
    if (now.step === "look" && online) {
      now.step = "reread";
      for (const list of lists) void list.refetch();
      return;
    }

    now.step = "done";
    const finish = async () => {
      let found: Item | undefined;
      let problem: unknown = online
        ? lists.find((list) => list.error)?.error
        : new ApiError(0, "NETWORK_UNAVAILABLE");
      try {
        if (online) found = await lookUp?.(target.id);
      } catch (error) {
        if (toApiError(error).status !== 404) problem = error;
      }
      if (visit.current !== now) return;
      if (found !== undefined) open(found);
      else
        toast({
          message: problem ? errorMessageKo(problem) : "삭제했거나 찾을 수 없는 항목이에요.",
          tone: "error",
        });
    };
    void finish();
  });
  useEffect(
    () => () => {
      visit.current = null;
    },
    [],
  );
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
