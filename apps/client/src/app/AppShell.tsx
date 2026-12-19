import { useQuery } from "@tanstack/react-query";
import { apiCall, apiClient } from "../platform/api";
import { isNativeAuth, nativeAuth } from "../platform/nativeAuth";
import { isRemindersOptedIn, subscribeReminders } from "../platform/navigation";
import { reminderItems } from "../platform/reminders";
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { NavLink, Link, useLocation } from "react-router";
import {
  Home,
  Landmark,
  CalendarClock,
  ShieldPlus,
  LayoutGrid,
  Search,
  ChevronLeft,
  ChevronRight,
  Sun,
  Moon,
  Monitor,
  WifiOff,
  BarChart3,
  Wrench,
  Settings,
} from "lucide-react";
import { useMonth } from "../shared/MonthContext";
import { currentMonthSeoul, formatMonthKo, formatRelativeKo } from "../shared/format";
import { useTheme } from "../shared/ThemeProvider";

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
    match: (p: string) => p.startsWith("/assets") || p.startsWith("/accounts"),
  },
  {
    to: "/living",
    label: "지출·수입",
    icon: CalendarClock,
    match: (p: string) =>
      p.startsWith("/living") ||
      p.startsWith("/income") ||
      p.startsWith("/cards") ||
      p.startsWith("/fixed-payments") ||
      p.startsWith("/expense-plans"),
  },
  {
    to: "/insurance",
    label: "보험",
    icon: ShieldPlus,
    match: (p: string) => p.startsWith("/insurance"),
  },
  {
    to: "/more",
    label: "생활·설정",
    icon: LayoutGrid,
    match: (p: string) =>
      p.startsWith("/more") ||
      p.startsWith("/homecare") ||
      p.startsWith("/appliances") ||
      p.startsWith("/consumables") ||
      p.startsWith("/reports") ||
      p.startsWith("/settings") ||
      p.startsWith("/activity"),
  },
] as const;

function OfflineBanner() {
  const lastSynced = useSyncExternalStore(subscribeLastSyncedAt, getLastSyncedAt, () => null);
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 bg-[var(--warning-soft)] px-4 py-1.5 text-xs font-semibold text-[var(--warning)]"
    >
      <WifiOff className="h-3.5 w-3.5" />
      <span>
        오프라인 읽기 전용 모드예요
        {lastSynced
          ? ` · 마지막 동기화 ${formatRelativeKo(new Date(lastSynced).toISOString())}`
          : ""}
      </span>
    </div>
  );
}

function useDailyReminders(online: boolean) {
  const optedIn = useSyncExternalStore(subscribeReminders, isRemindersOptedIn);
  const enabled = online && isNativeAuth() && optedIn;
  const month = currentMonthSeoul();
  const summary = useQuery({
    enabled,
    queryKey: ["overview", month],
    queryFn: () =>
      apiCall(() => apiClient.GET("/api/v1/household-overview", { params: { query: { month } } })),
  });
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
  const { month, prevMonth, nextMonth } = useMonth();
  const { mode, setMode } = useTheme();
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

  const cycleTheme = () => {
    setMode(mode === "system" ? "light" : mode === "light" ? "dark" : "system");
  };

  const ThemeIcon = mode === "light" ? Sun : mode === "dark" ? Moon : Monitor;
  const themeLabel =
    mode === "light" ? "라이트 모드" : mode === "dark" ? "다크 모드" : "시스템 테마";

  return (
    <div className="min-h-[100dvh] bg-[var(--bg)] text-[var(--text)] lg:flex">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--border)] lg:bg-[var(--surface)] lg:sticky lg:top-0 lg:h-screen">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)] text-sm font-extrabold text-white">
              살
            </div>
            <div>
              <p className="text-base font-extrabold tracking-tight text-[var(--text)]">살림북</p>
              <p className="text-[11px] text-[var(--text-muted)]">
                {member?.display_name ? `${member.display_name}님 가계` : "우리 집 공동 가계"}
              </p>
            </div>
          </Link>
        </div>

        <nav aria-label="주 메뉴" className="flex-1 space-y-1 px-3 py-2">
          {PRIMARY_TABS.map((tab) => {
            const active = tab.match(location.pathname);
            const TabIcon = tab.icon;
            return (
              <NavLink
                key={tab.to}
                to={tab.to}
                className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition-colors ${
                  active
                    ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                }`}
              >
                <TabIcon className="h-4.5 w-4.5 shrink-0" />
                <span>{tab.label}</span>
              </NavLink>
            );
          })}

          <div className="my-3 border-t border-[var(--border)] pt-3 space-y-1">
            <p className="px-3.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              바로가기
            </p>
            <NavLink
              to="/homecare"
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3.5 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                }`
              }
            >
              <Wrench className="h-4 w-4 shrink-0" />
              <span>가전·소모품</span>
            </NavLink>
            <NavLink
              to="/reports/annual"
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3.5 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                }`
              }
            >
              <BarChart3 className="h-4 w-4 shrink-0" />
              <span>연간 리포트</span>
            </NavLink>
            <NavLink
              to="/settings"
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3.5 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                }`
              }
            >
              <Settings className="h-4 w-4 shrink-0" />
              <span>설정·가족 관리</span>
            </NavLink>
          </div>
        </nav>

        <div className="border-t border-[var(--border)] p-3">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <span className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5" />
              전체 검색
            </span>
            <kbd className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-semibold">
              ⌘K
            </kbd>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Top Header */}
        <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--nav-bg)] pt-safe backdrop-blur-md">
          <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-2 px-4 sm:px-6">
            <div className="flex items-center gap-2 lg:hidden">
              <Link to="/" className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent)] text-xs font-extrabold text-white">
                  살
                </span>
                <span className="text-base font-extrabold tracking-tight text-[var(--text)]">
                  살림북
                </span>
              </Link>
            </div>

            {/* Global Month Switcher */}
            <div className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5">
              <button
                type="button"
                aria-label="이전 달"
                onClick={prevMonth}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-[5.5rem] text-center text-xs font-bold text-[var(--text)] tabular-nums sm:text-sm">
                {formatMonthKo(month)}
              </span>
              <button
                type="button"
                aria-label="다음 달"
                onClick={nextMonth}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="전체 검색 열기"
                onClick={() => setSearchOpen(true)}
                className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
              >
                <Search className="h-4.5 w-4.5" />
              </button>
              <button
                type="button"
                aria-label={`화면 테마 전환 (현재: ${themeLabel})`}
                title={themeLabel}
                onClick={cycleTheme}
                className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
              >
                <ThemeIcon className="h-4.5 w-4.5" />
              </button>
            </div>
          </div>

          {!online && <OfflineBanner />}
          {online && pendingWrites > 0 && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 bg-[var(--warning-soft)] p-3 text-xs text-[var(--warning)]"
            >
              <span>
                저장 결과를 확인하지 못한 요청이 {pendingWrites}건 있어요. 같은 내용으로 다시
                시도하거나 목록을 확인해 주세요.
              </span>
              <button
                className="sb-btn-secondary"
                type="button"
                onClick={() => void queryClient.invalidateQueries()}
              >
                목록 갱신
              </button>
              <button
                className="sb-btn-secondary"
                type="button"
                onClick={() => writeAttempts.acknowledge()}
              >
                모두 확인했어요 · 새 입력 시작
              </button>
            </div>
          )}
        </header>

        {/* Page Content */}
        <main className="mx-auto w-full max-w-5xl flex-1 px-4 pt-5 pb-24 sm:px-6 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation (5 Tabs) */}
      <nav
        aria-label="하단 탭 메뉴"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--nav-bg)] backdrop-blur-md pb-safe lg:hidden"
      >
        <div className="mx-auto grid max-w-lg grid-cols-5 px-1 pt-1.5">
          {PRIMARY_TABS.map((tab) => {
            const active = tab.match(location.pathname);
            const TabIcon = tab.icon;
            return (
              <NavLink
                key={tab.to}
                to={tab.to}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold transition-colors ${
                  active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                }`}
              >
                <TabIcon className="h-5 w-5" strokeWidth={active ? 2.4 : 1.9} />
                <span>{tab.label}</span>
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
  );
}
