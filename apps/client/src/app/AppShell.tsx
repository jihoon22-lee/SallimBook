import { useQuery } from "@tanstack/react-query";
import { overviewOptions } from "../shared/overviewQuery";
import { isNativeAuth, nativeAuth } from "../platform/nativeAuth";
import { isRemindersOptedIn, subscribeReminders } from "../platform/navigation";
import { reminderItems } from "../platform/reminders";
import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { NavLink, Link, useLocation } from "react-router";
import {
  Home,
  Landmark,
  CalendarClock,
  ShieldPlus,
  LayoutGrid,
  Search,
  WifiOff,
  Wrench,
} from "lucide-react";
import { currentMonthSeoul, formatRelativeKo } from "../shared/format";
import { ShellContext } from "../shared/ui";
import type { Shell } from "../shared/ui";

import { useOnlineStatus } from "../platform/offlineCache";
import { writeAttempts } from "../platform/writePolicy";
import { queryClient, getLastSyncedAt, subscribeLastSyncedAt } from "./queryClient";
import { useAuth } from "../features/auth/AuthProvider";

const GlobalSearchModal = lazy(() =>
  import("../shared/GlobalSearchModal").then((module) => ({ default: module.GlobalSearchModal })),
);

const PRIMARY_TABS = [
  { to: "/", label: "홈", icon: Home, match: (p: string) => p === "/" },
  {
    to: "/assets",
    label: "자산",
    icon: Landmark,
    match: (p: string) => p.startsWith("/assets"),
  },
  {
    to: "/living",
    label: "지출·수입",
    icon: CalendarClock,
    match: (p: string) => p.startsWith("/living"),
  },
  {
    to: "/insurance",
    label: "보험",
    icon: ShieldPlus,
    match: (p: string) => p.startsWith("/insurance"),
  },
  {
    to: "/more",
    label: "더보기",
    icon: LayoutGrid,
    match: (p: string) =>
      p.startsWith("/more") ||
      p.startsWith("/homecare") ||
      p.startsWith("/reports") ||
      p.startsWith("/settings") ||
      p.startsWith("/activity"),
  },
] as const;

function OfflineBanner() {
  const lastSynced = useSyncExternalStore(subscribeLastSyncedAt, getLastSyncedAt, () => null);
  return (
    <p
      role="status"
      className="flex items-center justify-center gap-2 bg-[var(--warning-soft)] px-4 py-1.5 text-xs font-medium text-[var(--warning)]"
    >
      <WifiOff aria-hidden className="h-4 w-4 shrink-0" />
      연결이 끊겨 보기만 할 수 있어요.
      {lastSynced ? ` ${formatRelativeKo(new Date(lastSynced).toISOString())} 내용이에요.` : ""}
    </p>
  );
}

/** A save whose answer never arrived. The same request is reused until the user checks it. */
function PendingWritesBanner() {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-x-3 bg-[var(--warning-soft)] px-4 py-1 text-xs text-[var(--warning)] sm:px-6"
    >
      <p className="py-1 font-medium">저장됐는지 확인하지 못한 입력이 있어요.</p>
      <div className="flex">
        <button
          type="button"
          className="sb-btn-ghost text-[var(--warning)]"
          onClick={() => void queryClient.invalidateQueries()}
        >
          다시 불러오기
        </button>
        <button
          type="button"
          className="sb-btn-ghost text-[var(--warning)]"
          onClick={() => writeAttempts.acknowledge()}
        >
          확인했어요
        </button>
      </div>
    </div>
  );
}

function useDailyReminders(online: boolean) {
  const optedIn = useSyncExternalStore(subscribeReminders, isRemindersOptedIn);
  const enabled = online && isNativeAuth() && optedIn;
  const month = currentMonthSeoul();
  const summary = useQuery({ ...overviewOptions(month), enabled });
  useEffect(() => {
    if (enabled && summary.data && !summary.isFetching && summary.isSuccess) {
      void nativeAuth.scheduleReminders(reminderItems(summary.data)).catch(() => {
        /* Retry at the next successful refresh. */
      });
    }
  }, [enabled, summary.data, summary.isFetching, summary.isSuccess]);
}

export function AppShell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { member, state } = useAuth();
  const pendingWrites = useSyncExternalStore(writeAttempts.subscribe, writeAttempts.pending);
  const online = useOnlineStatus() && !(state.status === "authenticated" && state.offline);
  useDailyReminders(online);
  const [searchOpen, setSearchOpen] = useState(false);

  // Cmd+K / Ctrl+K shortcut for global search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const shell = useMemo<Shell>(
    () => ({
      openSearch: () => setSearchOpen(true),
      banner: !online ? <OfflineBanner /> : pendingWrites > 0 ? <PendingWritesBanner /> : null,
    }),
    [online, pendingWrites],
  );

  // A PC has room to keep the most used sub-page one click away.
  const sideItems = [
    ...PRIMARY_TABS.slice(0, 4),
    {
      to: "/homecare",
      label: "가전·소모품",
      icon: Wrench,
      match: (p: string) => p.startsWith("/homecare"),
    },
    {
      ...PRIMARY_TABS[4],
      match: (p: string) => PRIMARY_TABS[4].match(p) && !p.startsWith("/homecare"),
    },
  ];

  return (
    <ShellContext.Provider value={shell}>
      <div className="min-h-[100dvh] bg-[var(--bg)] text-[var(--text)] lg:flex">
        <aside className="hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-56 lg:shrink-0 lg:flex-col lg:bg-[var(--surface)]">
          <Link to="/" className="px-6 pt-6 pb-4">
            <span className="block text-xl font-bold text-[var(--text)]">살림북</span>
            <span className="block text-xs text-[var(--text-muted)]">
              {member?.display_name ? `${member.display_name}님` : "우리 집"}
            </span>
          </Link>
          <nav aria-label="주 메뉴" className="flex-1 space-y-1 px-3">
            {sideItems.map((tab) => {
              const active = tab.match(location.pathname);
              const TabIcon = tab.icon;
              return (
                <NavLink
                  key={tab.to}
                  to={tab.to}
                  className={`flex min-h-11 items-center gap-3 rounded-xl px-3 font-medium ${
                    active
                      ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                  }`}
                >
                  <TabIcon className="h-5 w-5 shrink-0" />
                  {tab.label}
                </NavLink>
              );
            })}
          </nav>
          <div className="p-3">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
            >
              <Search className="h-5 w-5 shrink-0" />
              검색
              <kbd className="ml-auto text-xs font-normal text-[var(--text-muted)]">Ctrl K</kbd>
            </button>
          </div>
        </aside>

        <main className="mx-auto w-full max-w-5xl min-w-0 flex-1 px-4 pb-28 sm:px-6 lg:pb-12">
          {children}
        </main>

        <nav
          aria-label="하단 탭 메뉴"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--nav-bg)] pb-safe lg:hidden"
        >
          <div className="mx-auto grid max-w-lg grid-cols-5 pt-1">
            {PRIMARY_TABS.map((tab) => {
              const active = tab.match(location.pathname);
              const TabIcon = tab.icon;
              return (
                <NavLink
                  key={tab.to}
                  to={tab.to}
                  className={`flex min-h-12 flex-col items-center justify-center gap-0.5 text-[0.6875rem] ${
                    active
                      ? "font-semibold text-[var(--accent)]"
                      : "font-medium text-[var(--text-secondary)]"
                  }`}
                >
                  <TabIcon className="h-5.5 w-5.5" strokeWidth={active ? 2.2 : 1.8} />
                  {tab.label}
                </NavLink>
              );
            })}
          </div>
        </nav>

        {searchOpen && (
          <Suspense fallback={null}>
            <GlobalSearchModal open onClose={() => setSearchOpen(false)} />
          </Suspense>
        )}
      </div>
    </ShellContext.Provider>
  );
}
